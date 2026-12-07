import os
import re
import sys
import time
import types
import random
import threading
import datetime
from typing import Any, Dict, List, Optional

import database

# Safe fallback if OS-level libmagic1 is not installed on Linux (text messages don't need libmagic)
try:
    import magic  # noqa: F401
except Exception:
    _fake_magic = types.ModuleType("magic")
    _fake_magic.from_buffer = lambda b, mime=True: "application/octet-stream"
    _fake_magic.from_file = lambda p, mime=True: "application/octet-stream"
    sys.modules["magic"] = _fake_magic

NEONIZE_AVAILABLE = False
NEONIZE_IMPORT_ERROR = ""

try:
    import segno
    from neonize.client import NewClient
    from neonize.events import ConnectedEv, DisconnectedEv, LoggedOutEv, PairStatusEv
    from neonize.utils import build_jid
    NEONIZE_AVAILABLE = True
except Exception as _imp_err:
    NEONIZE_AVAILABLE = False
    NEONIZE_IMPORT_ERROR = str(_imp_err)

NUM_WA_SLOTS = 4
ARABIC_DIGITS_TRANS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")


def normalize_wa_phone(raw_phone: Any) -> str:
    if not raw_phone:
        return ""
    s = str(raw_phone).translate(ARABIC_DIGITS_TRANS)
    digits = re.sub(r"[^\d]", "", s)
    if digits.startswith("00966"):
        digits = digits[2:]
    elif digits.startswith("05") and len(digits) == 10:
        digits = "966" + digits[1:]
    elif digits.startswith("5") and len(digits) == 9:
        digits = "966" + digits
    elif digits.startswith("00"):
        digits = digits[2:]
    return digits


def get_slot_db_path(slot: int) -> str:
    # Slot 1 preserves the existing wa_session.db so already-paired users stay connected!
    if slot == 1:
        return os.path.join(database.DATA_DIR, "wa_session.db")
    return os.path.join(database.DATA_DIR, f"wa_session_{slot}.db")


class WhatsAppAutoEngine:
    def __init__(self, slot: int = 1) -> None:
        self.slot = slot
        self.db_path = get_slot_db_path(slot)
        self._lock = threading.RLock()
        self._client: Any = None
        self._thread: Optional[threading.Thread] = None
        self.status: str = "disconnected"  # disconnected | connecting | qr_ready | connected | logged_out | error
        self.qr_svg_data_uri: str = ""
        self.qr_updated_at: str = ""
        self.pair_code: str = ""
        self.connected_phone: str = ""
        self.last_error: str = ""

        # Bulk send background job state (independent per supervisor slot)
        self._job_thread: Optional[threading.Thread] = None
        self.job: Dict[str, Any] = {
            "slot": slot,
            "active": False,
            "cancel_requested": False,
            "job_id": "",
            "started_at": "",
            "finished_at": "",
            "total": 0,
            "sent": 0,
            "failed": 0,
            "current_index": 0,
            "current_name": "",
            "delay_min": 5,
            "delay_max": 8,
            "results": [],
        }

    def get_summary(self) -> Dict[str, Any]:
        with self._lock:
            self._sync_live_connected_locked()
            return {
                "slot": self.slot,
                "status": self.status,
                "connected": self.status == "connected",
                "connected_phone": self.connected_phone,
                "job_active": bool(self.job["active"]),
                "job_sent": int(self.job["sent"]),
                "job_total": int(self.job["total"]),
                "session_exists": os.path.exists(self.db_path) and os.path.getsize(self.db_path) > 0,
            }

    def _sync_live_connected_locked(self) -> None:
        is_conn = False
        if self._client is not None:
            try:
                is_conn = bool(self._client.is_connected() and self._client.is_logged_in())
            except Exception:
                is_conn = self.status == "connected"
        if is_conn and self.status != "connected":
            self.status = "connected"
            self.qr_svg_data_uri = ""
            self.pair_code = ""
            self._refresh_me_locked()

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            self._sync_live_connected_locked()
            return {
                "slot": self.slot,
                "available": NEONIZE_AVAILABLE,
                "import_error": NEONIZE_IMPORT_ERROR if not NEONIZE_AVAILABLE else "",
                "status": self.status,
                "connected": self.status == "connected",
                "connected_phone": self.connected_phone,
                "qr_svg": self.qr_svg_data_uri if self.status in ("qr_ready", "connecting") else "",
                "qr_updated_at": self.qr_updated_at,
                "pair_code": self.pair_code if self.status in ("qr_ready", "connecting") else "",
                "last_error": self.last_error,
                "session_exists": os.path.exists(self.db_path) and os.path.getsize(self.db_path) > 0,
                "job": self.get_job_snapshot(),
            }

    def _refresh_me_locked(self) -> None:
        if self._client is None:
            return
        try:
            me = self._client.get_me()
            if me and getattr(me, "JID", None) and getattr(me.JID, "User", ""):
                self.connected_phone = str(me.JID.User)
        except Exception:
            pass

    def auto_start_if_session_exists(self) -> None:
        if not NEONIZE_AVAILABLE:
            return
        if os.path.exists(self.db_path) and os.path.getsize(self.db_path) > 0:
            try:
                self.start_session(force_fresh=False)
            except Exception as e:
                with self._lock:
                    self.last_error = f"تعذر إعادة الاتصال التلقائي: {e}"

    def _delete_session_files(self) -> None:
        for suffix in ("", "-wal", "-shm", "-journal"):
            p = self.db_path + suffix
            if os.path.exists(p):
                try:
                    os.remove(p)
                except Exception:
                    pass

    def _build_client(self) -> Any:
        os.makedirs(database.DATA_DIR, exist_ok=True)
        # Unique uuid per slot guarantees Go's whatsmeow client registry keeps all 4 supervisors isolated
        client = NewClient(self.db_path, uuid=f"manfath_sup_{self.slot}")

        @client.qr
        def on_qr(_cli: Any, data_qr: bytes) -> None:
            try:
                qr_obj = segno.make_qr(data_qr)
                svg_uri = qr_obj.svg_data_uri(scale=6, border=2, dark="#0f172a", light="#ffffff")
                with self._lock:
                    self.qr_svg_data_uri = svg_uri
                    self.qr_updated_at = datetime.datetime.now().strftime("%H:%M:%S")
                    self.status = "qr_ready"
                    self.last_error = ""
            except Exception as e:
                with self._lock:
                    self.last_error = f"خطأ توليد رمز QR: {e}"

        @client.event(PairStatusEv)
        def on_pair(_cli: Any, event: Any) -> None:
            with self._lock:
                try:
                    if getattr(event, "ID", None) and getattr(event.ID, "User", ""):
                        self.connected_phone = str(event.ID.User)
                except Exception:
                    pass
                self.status = "connected"
                self.qr_svg_data_uri = ""
                self.pair_code = ""
                self.last_error = ""

        @client.event(ConnectedEv)
        def on_connected(_cli: Any, _event: Any) -> None:
            with self._lock:
                self.status = "connected"
                self.qr_svg_data_uri = ""
                self.pair_code = ""
                self.last_error = ""
                self._refresh_me_locked()

        @client.event(DisconnectedEv)
        def on_disconnected(_cli: Any, _event: Any) -> None:
            with self._lock:
                if self.status == "connected":
                    self.status = "connecting"

        @client.event(LoggedOutEv)
        def on_logged_out(_cli: Any, _event: Any) -> None:
            with self._lock:
                self.status = "logged_out"
                self.connected_phone = ""
                self.qr_svg_data_uri = ""
                self.pair_code = ""
                self.last_error = "تم تسجيل الخروج من الجوال. يرجى مسح رمز QR مرة أخرى للربط."

        return client

    def start_session(self, force_fresh: bool = False) -> Dict[str, Any]:
        if not NEONIZE_AVAILABLE:
            return {
                "success": False,
                "detail": f"مكتبة ربط الواتساب غير مثبتة على هذا الجهاز: {NEONIZE_IMPORT_ERROR}",
            }

        with self._lock:
            if not force_fresh and self.status == "connected" and self._client is not None:
                return {"success": True, "slot": self.slot, "status": "connected", "message": "الواتساب متصل بالفعل"}

            if not force_fresh and self._thread is not None and self._thread.is_alive() and self.status in ("connecting", "qr_ready"):
                return {"success": True, "slot": self.slot, "status": self.status, "message": "جاري تجهيز رمز QR..."}

            old_client = self._client
            self._client = None
            self.qr_svg_data_uri = ""
            self.pair_code = ""
            self.last_error = ""
            self.status = "connecting"

        if old_client is not None:
            try:
                old_client.disconnect()
            except Exception:
                pass
            time.sleep(0.4)

        if force_fresh:
            self._delete_session_files()

        def _runner() -> None:
            try:
                cli = self._build_client()
                with self._lock:
                    self._client = cli
                cli.connect()
            except Exception as e:
                with self._lock:
                    self.last_error = f"تعذر الاتصال بواتساب: {e}"
                    if self.status != "logged_out":
                        self.status = "error"

        t = threading.Thread(target=_runner, name=f"whatsapp-neonize-slot-{self.slot}", daemon=True)
        with self._lock:
            self._thread = t
        t.start()

        return {"success": True, "slot": self.slot, "status": "connecting", "message": "جاري الاتصال وتوليد رمز QR..."}

    def start_phone_pairing(self, raw_phone: str) -> Dict[str, Any]:
        if not NEONIZE_AVAILABLE:
            return {"success": False, "detail": f"مكتبة ربط الواتساب غير مثبتة: {NEONIZE_IMPORT_ERROR}"}

        phone = normalize_wa_phone(raw_phone)
        if not phone or len(phone) < 10:
            return {"success": False, "detail": "يرجى إدخال رقم الجوال بشكل صحيح (مثال: 05xxxxxxxx)"}

        self.logout_session(delete_files=True)
        time.sleep(0.4)

        result_holder: Dict[str, Any] = {"code": "", "error": ""}
        code_event = threading.Event()

        def _pair_runner() -> None:
            try:
                cli = self._build_client()
                with self._lock:
                    self._client = cli
                    self.status = "connecting"

                def _conn_sub():
                    try:
                        cli.connect()
                    except Exception as ce:
                        with self._lock:
                            self.last_error = str(ce)

                ct = threading.Thread(target=_conn_sub, name=f"whatsapp-pair-connect-{self.slot}", daemon=True)
                ct.start()
                time.sleep(2.5)
                code = cli.PairPhone(phone=phone, show_push_notification=True)
                with self._lock:
                    self.pair_code = str(code or "")
                    self.status = "qr_ready"
                result_holder["code"] = str(code or "")
                code_event.set()
            except Exception as e:
                result_holder["error"] = str(e)
                with self._lock:
                    self.last_error = f"تعذر توليد رمز الربط برقم الجوال: {e}"
                code_event.set()

        t = threading.Thread(target=_pair_runner, name=f"whatsapp-pair-phone-{self.slot}", daemon=True)
        with self._lock:
            self._thread = t
        t.start()

        code_event.wait(timeout=15.0)
        if result_holder["code"]:
            return {
                "success": True,
                "slot": self.slot,
                "pair_code": result_holder["code"],
                "message": "تم توليد رمز الربط بنجاح. أدخله في الواتساب > الأجهزة المرتبطة > الربط برقم الهاتف.",
            }
        return {
            "success": False,
            "detail": result_holder["error"] or "انتهت مهلة توليد رمز الربط. يمكنك استخدام مسح رمز QR بدلاً من ذلك.",
        }

    def logout_session(self, delete_files: bool = True) -> Dict[str, Any]:
        self.stop_bulk_job()
        with self._lock:
            cli = self._client
            self._client = None
            self.status = "disconnected"
            self.connected_phone = ""
            self.qr_svg_data_uri = ""
            self.pair_code = ""
            self.last_error = ""

        if cli is not None:
            try:
                if delete_files:
                    cli.logout()
            except Exception:
                pass
            try:
                cli.disconnect()
            except Exception:
                pass

        if delete_files:
            time.sleep(0.3)
            self._delete_session_files()

        return {"success": True, "slot": self.slot, "message": f"تم فصل ربط واتساب المشرف ({self.slot}) بنجاح"}

    def send_single_message(self, raw_phone: str, message_text: str) -> Dict[str, Any]:
        if not NEONIZE_AVAILABLE:
            return {"success": False, "error": "محرك الواتساب المدمج غير متاح"}

        phone = normalize_wa_phone(raw_phone)
        if not phone or len(phone) < 9:
            return {"success": False, "error": "رقم الجوال غير صالح"}

        with self._lock:
            cli = self._client
            is_ready = self.status == "connected" and cli is not None

        if not is_ready:
            return {"success": False, "error": f"واتساب هذا المشرف غير متصل. يرجى ربطه أولاً بمسح كود QR."}

        try:
            jid = build_jid(phone)
            cli.send_message(jid, message_text)
            return {"success": True, "phone": phone, "slot": self.slot}
        except Exception as e:
            return {"success": False, "error": str(e)}

    def get_job_snapshot(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "slot": self.slot,
                "active": self.job["active"],
                "cancel_requested": self.job["cancel_requested"],
                "job_id": self.job["job_id"],
                "started_at": self.job["started_at"],
                "finished_at": self.job["finished_at"],
                "total": self.job["total"],
                "sent": self.job["sent"],
                "failed": self.job["failed"],
                "current_index": self.job["current_index"],
                "current_name": self.job["current_name"],
                "delay_min": self.job["delay_min"],
                "delay_max": self.job["delay_max"],
                "results": list(self.job["results"]),
            }

    def stop_bulk_job(self) -> Dict[str, Any]:
        with self._lock:
            if self.job["active"]:
                self.job["cancel_requested"] = True
        return {"success": True, "slot": self.slot, "message": "تم طلب إيقاف الإرسال الجماعي"}

    def start_bulk_job(self, recipients: List[Dict[str, Any]], delay_min: int = 5, delay_max: int = 8) -> Dict[str, Any]:
        if not NEONIZE_AVAILABLE:
            return {"success": False, "detail": "محرك الواتساب غير مثبت على الخادم"}

        with self._lock:
            if self.status != "connected" or self._client is None:
                return {"success": False, "detail": "واتساب هذا المشرف غير متصل حالياً! يرجى ربطه أولاً بمسح كود QR."}
            if self.job["active"]:
                return {"success": False, "detail": "توجد عملية إرسال جماعي قيد التنفيذ حالياً لهذا المشرف. انتظر اكتمالها أو أوقفها أولاً."}

            d_min = max(3, min(30, int(delay_min)))
            d_max = max(d_min, min(45, int(delay_max)))

            self.job = {
                "slot": self.slot,
                "active": True,
                "cancel_requested": False,
                "job_id": f"wa-job-s{self.slot}-{int(time.time())}",
                "started_at": datetime.datetime.now().strftime("%H:%M:%S"),
                "finished_at": "",
                "total": len(recipients),
                "sent": 0,
                "failed": 0,
                "current_index": 0,
                "current_name": "",
                "delay_min": d_min,
                "delay_max": d_max,
                "results": [],
            }

        def _worker() -> None:
            for idx, item in enumerate(recipients):
                with self._lock:
                    if self.job["cancel_requested"]:
                        break
                    self.job["current_index"] = idx + 1
                    self.job["current_name"] = item.get("full_name", "")

                cust_id = item.get("id")
                full_name = item.get("full_name", "")
                phone = item.get("phone", "")
                msg = item.get("message", "")

                res = self.send_single_message(phone, msg)
                now_t = datetime.datetime.now().strftime("%H:%M:%S")

                with self._lock:
                    if res.get("success"):
                        self.job["sent"] += 1
                        self.job["results"].append({
                            "id": cust_id,
                            "full_name": full_name,
                            "phone": phone,
                            "status": "sent",
                            "error": "",
                            "sent_at": now_t,
                        })
                    else:
                        self.job["failed"] += 1
                        self.job["results"].append({
                            "id": cust_id,
                            "full_name": full_name,
                            "phone": phone,
                            "status": "failed",
                            "error": res.get("error", "خطأ غير معروف"),
                            "sent_at": now_t,
                        })

                if idx < len(recipients) - 1:
                    wait_sec = random.uniform(d_min, d_max)
                    waited = 0.0
                    while waited < wait_sec:
                        with self._lock:
                            if self.job["cancel_requested"]:
                                break
                        step = min(0.5, wait_sec - waited)
                        time.sleep(step)
                        waited += step

            with self._lock:
                self.job["active"] = False
                self.job["finished_at"] = datetime.datetime.now().strftime("%H:%M:%S")
                self.job["current_name"] = ""

        jt = threading.Thread(target=_worker, name=f"whatsapp-bulk-sender-slot-{self.slot}", daemon=True)
        with self._lock:
            self._job_thread = jt
        jt.start()

        return {
            "success": True,
            "slot": self.slot,
            "message": f"بدأ الإرسال التلقائي في الخلفية لـ {len(recipients)} عميل بنجاح",
            "job": self.get_job_snapshot(),
        }


class WhatsAppManager:
    def __init__(self, num_slots: int = NUM_WA_SLOTS) -> None:
        self.num_slots = num_slots
        self.engines: Dict[int, WhatsAppAutoEngine] = {
            i: WhatsAppAutoEngine(slot=i) for i in range(1, num_slots + 1)
        }

    def get_slot(self, slot: int = 1) -> WhatsAppAutoEngine:
        s = int(slot) if slot else 1
        if s < 1 or s > self.num_slots:
            s = 1
        return self.engines[s]

    def get_all_summaries(self) -> Dict[str, Dict[str, Any]]:
        return {str(i): self.engines[i].get_summary() for i in range(1, self.num_slots + 1)}

    def get_status(self, slot: int = 1) -> Dict[str, Any]:
        eng = self.get_slot(slot)
        st = eng.get_status()
        st["slots"] = self.get_all_summaries()
        return st

    def auto_start_if_session_exists(self) -> None:
        def _staggered_boot() -> None:
            for i in range(1, self.num_slots + 1):
                eng = self.engines[i]
                if os.path.exists(eng.db_path) and os.path.getsize(eng.db_path) > 0:
                    eng.auto_start_if_session_exists()
                    time.sleep(1.2)
        t = threading.Thread(target=_staggered_boot, name="whatsapp-staggered-boot", daemon=True)
        t.start()


# Singleton multi-supervisor manager (keeps wa_engine alias for compatibility)
wa_manager = WhatsAppManager(NUM_WA_SLOTS)
wa_engine = wa_manager
