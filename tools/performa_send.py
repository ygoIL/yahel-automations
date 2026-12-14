#!/usr/bin/env python3
"""עדכון הפרפורמה של הבוקר – יוסי, לירן, ירדן וסטיב (בקשת סטיב 14/12/2026).

מוריד את הפרפורמה של היום מ-make-runner (/admin/files), מחשב פעם אחת עם
tools/performa_msgs.py ושולח לכל ארבעתם את אותו טקסט (רק הפנייה בשם שונה).

  python3 tools/performa_send.py            # שליחה אמיתית
  python3 tools/performa_send.py --dry      # רק מדפיס את ההודעה, לא שולח

מפתח: משתנה הסביבה ADMIN_KEY, ואם אין – נלקח מ-Railway דרך tools/railway_keys.py
(בלי להדפיס אותו). שליחה דרך /admin/run/9900449?dry=0.

כללים:
- אין פרפורמה של היום → לא שולחים להם. ביום שישי מסיימים בשקט (הפרפורמה מגיעה מאוחר),
  בשאר הימים – התראה אחת לסטיב.
- בדיקת שפיות נכשלה או הסקריפט נפל → לא שולחים להם, התראה לסטיב.
- כבר יצאה היום לנמען הודעה עם "פרפורמה ל-DD/MM" → לא שולחים לו שוב.
  אם זו הודעה בנוסח הישן (בלי השורה של 09/12) – מוסיפים את זה להתראה לסטיב.
"""
import datetime as dt
import json
import os
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

BASE = "https://make-runner-production.up.railway.app"
HERE = os.path.dirname(os.path.abspath(__file__))
STEVE = "972544604246"
RECIPIENTS = [  # (שם לפנייה, טלפון)
    ("יוסי", "972523332505"),
    ("לירן", "972549194091"),
    ("ירדן", "972504445169"),
    ("ירדיב", STEVE),
]
MARK = "(עסקאות ה-179 מ-09/12"  # שורה שקיימת רק בנוסח החדש


def admin_key():
    k = os.environ.get("ADMIN_KEY")
    if k:
        return k
    sys.path.insert(0, HERE)
    import railway_keys as rk  # noqa: E402
    project, env, services = rk.resolve()
    k = rk.variables(project, env, services["make-runner"]["id"]).get("ADMIN_KEY")
    if not k:
        sys.exit("error: ADMIN_KEY not found")
    return k


def req(key, method, path, body=None, timeout=120, raw=False):
    data = json.dumps(body).encode() if body is not None else None
    h = {"x-admin-key": key, "User-Agent": "yahel-performa-send/1.0"}
    if data:
        h["Content-Type"] = "application/json"
    r = urllib.request.urlopen(urllib.request.Request(BASE + path, data=data, headers=h, method=method), timeout=timeout)
    b = r.read()
    return b if raw else json.loads(b or b"null")


def send(key, phone, msg):
    r = req(key, "POST", "/admin/run/9900449?dry=0", {"phone": phone, "message": msg})
    return (r or {}).get("status") == "success", (r or {}).get("error")


def sent_today(key, dd):
    """טלפון -> טקסט של הודעת פרפורמה שכבר יצאה היום."""
    out = None
    for _ in range(3):  # בלי בדיקת כפילויות לא שולחים
        try:
            out = req(key, "GET", "/admin/green/lastOutgoingMessages?minutes=720")
            break
        except Exception:
            import time
            time.sleep(20)
    if out is None:
        return None
    if isinstance(out, dict):
        out = out.get("body", out)
    got = {}
    for m in out if isinstance(out, list) else []:
        t = m.get("textMessage") or (m.get("extendedTextMessage") or {}).get("text") or ""
        if f"פרפורמה ל-{dd}" in t:
            got.setdefault(m.get("chatId", "")[:12], t)
    return got


def main():
    dry = "--dry" in sys.argv
    now = dt.datetime.now(ZoneInfo("Asia/Jerusalem"))
    today = now.date()
    iso, dd = today.isoformat(), today.strftime("%d/%m")
    key = admin_key()

    def alert(text):
        print("ALERT:", text)
        if not dry:
            send(key, STEVE, "⚠️ עדכון הפרפורמה ליוסי/לירן/ירדן – " + text)

    name = f"1054_פרפורמת משווקים_{iso}.xlsx"
    files = req(key, "GET", "/admin/files")
    files = files if isinstance(files, list) else files.get("files", [])
    if not any(f.get("name") == name for f in files):
        if today.weekday() == 4:  # שישי
            print("no performa yet (Friday) – nothing sent")
            return
        alert(f"לא נשלח: אין פרפורמה של {dd} בשרת")
        return

    tmp = tempfile.mkdtemp(prefix="perf_")
    xlsx, out = os.path.join(tmp, "perf.xlsx"), os.path.join(tmp, "msgs.json")
    with open(xlsx, "wb") as f:
        f.write(req(key, "GET", "/admin/files/" + urllib.parse.quote(name), raw=True))
    p = subprocess.run([sys.executable, "-I", os.path.join(HERE, "performa_msgs.py"), xlsx, iso, out],
                       capture_output=True, text=True, timeout=300)
    if p.returncode != 0 or not os.path.exists(out):
        alert(f"לא נשלח: החישוב נכשל ({(p.stderr or '').strip().splitlines()[-1:] or ['?']})")
        return
    d = json.load(open(out))
    n = d["numbers"]
    ok = n["sold"] > 0 and 0 < n["active"] <= n["sold"] and 0 <= n["pct179"] < 1 and n["ainet"] > 0
    if not ok:
        alert(f"לא נשלח: המספרים לא הגיוניים ({json.dumps(n, ensure_ascii=False)[:300]})")
        return

    body = d["liran"].split("\n", 1)[1]  # בלי שורת הפנייה
    print(body)
    if dry:
        print(json.dumps(n, ensure_ascii=False))
        return

    already = sent_today(key, dd)
    if already is None:
        alert("לא נשלח: אין גישה ליומן הוואטסאפ לבדיקת כפילויות")
        return
    old_style, results = [], []
    for nm, ph in RECIPIENTS:
        if ph in already:
            if MARK not in already[ph]:
                old_style.append(nm)
            results.append(f"{nm}: כבר נשלח היום")
            continue
        good, err = send(key, ph, f"בוקר טוב {nm} ☀️\n{body}")
        results.append(f"{nm}: {'נשלח' if good else 'נכשל ' + str(err)}")
    print(" | ".join(results))
    fails = [r for r in results if "נכשל" in r]
    if old_style:
        alert("הריצה הישנה בסשן של בקרת הפרפורמה עדיין שלחה היום בנוסח הישן ל" + ", ".join(old_style)
              + ", ולכן לא נשלח להם העדכון החדש. צריך לעצור שם את השליחה ליוסי/לירן/ירדן.")
    if fails:
        alert("שליחה נכשלה: " + "; ".join(fails))


if __name__ == "__main__":
    main()
