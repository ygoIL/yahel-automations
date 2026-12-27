#!/usr/bin/env python3
"""עדכון פרפורמה בוקר ליוסי וללירן – חישוב אחד, שתי הודעות עם אותם מספרים.

שימוש:  python3 -I performa_msgs.py <perf.xlsx> <YYYY-MM-DD של היום> [out.json]
פלט:    JSON עם yossi, liran (טקסט ההודעה) ו-numbers (כל המספרים לבדיקה).

כללים (סטיב, 14/12/2026):
- כל הפרפורמה (כל הנציגים שבה), לא רק הצוות שלנו.
- אקטיבציות = לשונית הפרימיום בלבד (בלי דיסקאונט), ערוץ משווקים מורשים בלבד.
- עסקאות 179 שנמכרו ב-09/12, 24/12 ו-25/12/2026 (ימים ללא הגבלה) לא נספרות בכלל בחישוב ה-179:
  לא באחוז, לא בצפי ולא בהערכת ה-199. לאחוז האקטיבציה הן כן נספרות (הן מכירות אמיתיות).
- מחיר 149 נחשב 199. המגבלה 25%.
- שורת "חסרות" אחת: כמה מכירות 199/209 צריך כדי לרדת מתחת ל-25%, כולל מה שבצפי
  ולפי אחוז האקטיבציה. אם יש מרווח – כמה מכירות 179 אפשר בערך כל בוקר עד סוף החודש.
- בלי בדיחה.
"""
import sys, json, math, datetime as dt
import pandas as pd

NO_LIMIT_DAYS = {"2026-12-09", "2026-12-24", "2026-12-25"}  # 24-25/12: ירדיב 27/12/2026
LIMIT = 0.25


def load(x, sheet):
    df = pd.read_excel(x, sheet, header=1)
    df.columns = [str(c).strip() for c in df.columns]
    key = "מס' לקוח" if "מס' לקוח" in df.columns else "מספר לקוח"
    df = df[pd.to_numeric(df[key], errors="coerce").notna()].copy()
    df["cid"] = pd.to_numeric(df[key]).astype("int64")
    # שורת סיכום של yes (מספר שורות במקום מספר לקוח, בלי שם נציג)
    name = "שם נציג מוכר - SF"
    if name in df.columns:
        df = df[df[name].notna() | (df["cid"] > 100000)]
    df = df[df["cid"] > 100000]
    # רק ערוץ "משווקים מורשים" (לא מכירה טלפונית נכנסת / צוות מאוחד של yes) – סטיב 14/12
    ch = "ערוץ מכירה - תאור"
    if ch in df.columns:
        df = df[df[ch].astype(str).str.strip() == "משווקים מורשים"]
    return df


def flag(df, col):
    if col not in df.columns:
        return pd.Series(False, index=df.index)
    return pd.to_numeric(df[col], errors="coerce").fillna(0) > 0


def price(df):
    return pd.to_numeric(df.get("מחיר מבצע"), errors="coerce")


def day(df, col):
    return pd.to_datetime(df[col], errors="coerce", dayfirst=True).dt.strftime("%Y-%m-%d")


def workdays_left(today):
    d, n = today, 0
    end = (today.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
    while d < end:
        if d.weekday() in (6, 0, 1, 2, 3):  # א'–ה'
            n += 1
        d += dt.timedelta(days=1)
    return max(n, 1)


def main():
    path, today_s = sys.argv[1], sys.argv[2]
    out = sys.argv[3] if len(sys.argv) > 3 else None
    today = dt.date.fromisoformat(today_s)
    x = pd.ExcelFile(path)

    S = load(x, "מכירות - ללא עיסקיים")
    S = S[S["סטטוס מכירה"].notna()]
    S["sd"] = day(S, "תאריך מכירה")
    # אקטיבציות = רק לשונית הפרימיום, בלי דיסקאונט (כך לירן סופר – 14/12)
    acts = [load(x, s) for s in x.sheet_names if s.startswith("אקטיבציות") and "פרימיום" in s]
    prem_n = sum(a["cid"].nunique() for a, n in zip(acts, [s for s in x.sheet_names if s.startswith("אקטיבציות")]) if "פרימיום" in n)
    A = pd.concat(acts)
    A = A[A["תאריך האקטיבציה"].notna()].drop_duplicates("cid")
    A["sd"] = day(A, "תאריך מכירה")
    D = load(x, "ניתוקים").drop_duplicates("cid")

    sold = S["cid"].nunique()
    active = len(A)
    act_rate = active / sold if sold else 0

    # פעילים עם אינטרנט ו-179 (בלי ימים ללא הגבלה)
    inet = A[flag(A, "אינדיקציה ל-ISP באקטיבציה")]
    p = price(inet)
    nl = inet["sd"].isin(NO_LIMIT_DAYS) & (p == 179)
    inet_c = inet[~nl]
    a179 = int((price(inet_c) == 179).sum())
    ainet = len(inet_c)
    pct179 = a179 / ainet if ainet else 0

    # צפי: סגורות/ממתינות בלי אקטיבציה
    op = S[S["סטטוס מכירה"].isin(["מכירה סגורה", "מכירה ממתינה"]) & ~S["cid"].isin(A["cid"])]
    op = op.drop_duplicates("cid")
    fib = flag(op, "אינדיקציה ל-ISP במכירה")
    op_nl = op["sd"].isin(NO_LIMIT_DAYS) & (price(op) == 179)
    exp_yes = int((~fib).sum())
    exp_fib_all = op[fib]
    exp_fib = exp_fib_all[~op_nl[fib]]
    o_inet = len(exp_fib)
    o179 = int((price(exp_fib) == 179).sum())

    disc = len(D)
    disc_pct = disc / active if active else 0

    # התקנות היום (כל הפרפורמה)
    inst_today = None
    inst_sheets = [s for s in x.sheet_names if s.startswith("התקנות")]
    if inst_sheets:
        I = load(x, inst_sheets[0])
        inst_today = int((day(I, "תאריך מתואם מול לקוח") == today_s).sum())

    # 179 שהוקמו ביום המכירות האחרון לפני היום
    prev = S[(S["sd"] < today_s)]["sd"].max()
    y = S[(S["sd"] == prev) & (S["סטטוס מכירה"] != "מכירה מבוטלת")]
    y179 = y[price(y) == 179]
    per = y179["שם נציג מוכר - SF"].astype(str).str.strip().str.split().str[0].value_counts()

    # הערכה – כולל צפי, לפי אחוז האקטיבציה
    r = act_rate or 1
    f179 = a179 + r * o179
    finet = ainet + r * o_inet
    need199 = (f179 / LIMIT - finet) / r
    wl = workdays_left(today)
    if need199 > 0:
        est = (f"כדי לרדת מתחת ל-25% צריך בערך עוד {math.ceil(need199)} מכירות 199/209 "
               f"(כולל מה שבצפי), ועדיף לעצור 179 עד אז. זו הערכה.")
    else:
        room = (LIMIT * finet - f179) / (r * (1 - LIMIT))
        est = (f"יש מרווח: אפשר בערך {int(room // wl)} מכירות 179 כל בוקר עד סוף החודש "
               f"ועדיין להישאר מתחת ל-25%. זו הערכה.")

    dd = today.strftime("%d/%m")
    pd_s = dt.date.fromisoformat(prev).strftime("%d/%m") if isinstance(prev, str) else ""
    warn = " ⚠️" if pct179 > LIMIT else ""
    body = [
        f"פרפורמה ל-{dd}:",
        "",
        f"אקטיבציה: {active} הותקנו מתוך {sold} שהוקמו, {act_rate*100:.1f}%",
        f"179: {pct179*100:.1f}% מהאינטרנט ({a179} מתוך {ainet}), המגבלה 25%{warn}",
        f"פעילים: {active}, מהם {len(inet)} עם אינטרנט",
        f"ניתוקים: {disc_pct*100:.1f}% ({disc} מתוך {active} פעילים)",
        f"בצפי: {exp_yes} יס בלבד, {o_inet} יס+סיב ({o179} מהם ב-179)",
    ]
    if inst_today is not None:
        body.append(f"היום מתוכננות {inst_today} התקנות")
    body += ["", f"179 שהוקמו אתמול ({pd_s}), {len(y179)} מתוך {len(y)} מכירות:"]
    body += [f"{n}: {c}" for n, c in per.items()] or ["אין"]
    body += ["", est, "", "(עסקאות ה-179 מ-09/12, 24/12 ו-25/12, ימים ללא הגבלה, לא נספרות בחישובי ה-179)", "", "ד״ש מירדן וסטיב"]
    text = "\n".join(body)

    res = {
        "yossi": "בוקר טוב יוסי ☀️\n" + text,
        "liran": "בוקר טוב לירן ☀️\n" + text,
        "yarden": "בוקר טוב ירדן ☀️\n" + text,
        "numbers": dict(sold=sold, active=active, premium=prem_n, act_rate=round(act_rate, 4), a179=a179, ainet=ainet,
                        pct179=round(pct179, 4), inet_active_all=len(inet), excluded_179_active=int(nl.sum()),
                        excluded_179_open=int(op_nl.sum()), exp_yes=exp_yes, exp_fib=len(exp_fib_all),
                        exp_fib_179=o179, disc=disc, inst_today=inst_today, prev_day=prev,
                        y_sales=len(y), y179=len(y179), need199=round(need199, 1), workdays_left=wl),
    }
    s = json.dumps(res, ensure_ascii=False, indent=1)
    if out:
        open(out, "w").write(s)
    print(s)


if __name__ == "__main__":
    main()
