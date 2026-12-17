# מילוי קמפיין "מצטרפים" ביהל דיילר מהמאגר. שימוש: python3 joiners_fill.py <H2|auto> [target=3000] [repo path]
import json,subprocess,urllib.parse,urllib.request,re,sys,time
from concurrent.futures import ThreadPoolExecutor
D="https://dialer.yahelglobal.co.il/api/v1"; CAMP="0d95baa7-bcda-422e-847f-20b56c09ed58"
SS="1Zr8LinwSfON9R8rmPS5y5WVyHPpQxXdVe7ANwO1n40I"; REPO=sys.argv[3] if len(sys.argv)>3 else "."
START=None if sys.argv[1]=="auto" else int(sys.argv[1]); TARGET=int(sys.argv[2]) if len(sys.argv)>2 else 3000; MAXSCAN=15000; BATCH=200
def api(path,method="GET",body=None):
    for a in range(8):
        try:
            req=urllib.request.Request(D+path,method=method,headers={"X-Api-Key":"dummy","Content-Type":"application/json"},data=json.dumps(body).encode() if body is not None else None)
            with urllib.request.urlopen(req,timeout=120) as r: return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code==404: return {"found":False}
            if e.code not in (429,500,502,503,504): raise RuntimeError(f"dialer {e.code} {e.read()[:200]}")
        except (urllib.error.URLError,TimeoutError): pass
        time.sleep(10*(a+1))
    raise RuntimeError("dialer unavailable after retries")
def sheet(rng):
    url=f"https://sheets.googleapis.com/v4/spreadsheets/{SS}/values/"+urllib.parse.quote(rng)
    for a in range(4):
        r=subprocess.run(["python3",f"{REPO}/tools/railway_keys.py","call","make-runner","GET","/admin/gapi?url="+urllib.parse.quote(url,safe='')],capture_output=True,text=True)
        try: return json.loads(r.stdout.split('\n',1)[1])['body'].get('values',[])
        except Exception: time.sleep(60)
    raise RuntimeError("sheet read failed")
def norm(p):
    d=re.sub(r"\D","",str(p))
    if d.startswith("972"): d="0"+d[3:]
    if len(d)==9 and d.startswith("5"): d="0"+d
    return d if re.fullmatch(r"05\d{8}",d) else None
def count_open():
    n=0;cur=None
    while True:
        d=api(f"/public/campaigns/{CAMP}/leads?state=OPEN&limit=500"+(f"&cursor={cur}" if cur else ""))
        n+=len(d.get("items",[]));cur=d.get("nextCursor")
        if not cur: return n
if START is None:
    v=sheet("מצטרפים_מאגר!H2"); START=int(float(v[0][0])) if v and v[0] else 2
camp=[c for c in (lambda d:d.get("items",d) if isinstance(d,dict) else d)(api("/public/campaigns")) if c.get("id")==CAMP]
if not camp: raise SystemExit(json.dumps({"error":"campaign מצטרפים not found"},ensure_ascii=False))
before=count_open(); need=max(0,TARGET-before)
out={"status":camp[0].get("status"),"open_before":before,"need":need,"start":START,"added":0,"skip":{},"open_elsewhere":{},"wrapped":False}
if need==0: out["open_after"]=before; out["next"]=START; print(json.dumps(out,ensure_ascii=False)); sys.exit()
LAST=len(sheet("מצטרפים_מאגר!A1:A30000"))
nxt=START if 2<=START<=LAST else 2; scanned=0; seen=set()
def inc(d,k): d[k]=d.get(k,0)+1
while out["added"]<need and scanned<MAXSCAN:
    if nxt>LAST:
        if out["wrapped"]: break
        nxt=2; out["wrapped"]=True
    a=nxt; b=min(a+499,LAST); vals=sheet(f"מצטרפים_מאגר!A{a}:F{b}")
    vals+= [[]]*((b-a+1)-len(vals))
    rows=[]
    for i,r in enumerate(vals):
        r=(list(r)+[""]*6)[:6]; ph=norm(r[0]); rows.append((a+i,ph,r))
    phones=[p for _,p,_ in rows if p]
    with ThreadPoolExecutor(3) as ex: info=dict(zip(phones,ex.map(lambda p: api(f"/public/customers/{p}"),phones)))
    send=[]
    for row,ph,r in rows:
        if not ph: inc(out["skip"],"טלפון לא תקין"); continue
        if ph in seen: inc(out["skip"],"כפול בריצה"); continue
        seen.add(ph); inf=info[ph]
        if inf.get("found"):
            c=inf.get("customer",{})
            if c.get("doNotCall") or c.get("blocked"): inc(out["skip"],"חסום/לא להתקשר"); continue
            if inf.get("openLeads"): inc(out["open_elsewhere"],",".join(sorted({x.get("campaignName","?") for x in inf["openLeads"]}))); continue
            labels=" ".join(str(l.get("statusLabel")) for l in inf.get("closedLeads") or [])
            if "לקוח פעיל" in labels: inc(out["skip"],"לקוח פעיל"); continue
            if re.search("מוטרד|להסיר|אל תתקשר|כבר לקוח|אין תשתית|עסקה",labels): inc(out["skip"],"סטטוס חוסם"); continue
        send.append({"phone":ph,"firstName":r[1],"lastName":r[2],"note":" – ".join(x for x in (r[3],r[5]) if x),"externalId":f"mtz-{row}","_row":row})
    i=0; last_row=b
    while i<len(send):
        if out["added"]>=need: last_row=send[i-1]["_row"]; break
        chunk=send[i:i+BATCH]; i+=len(chunk)
        res=api(f"/public/campaigns/{CAMP}/leads/bulk","POST",{"leads":[{k:v for k,v in x.items() if k!="_row"} for x in chunk],"source":"מצטרפים – מילוי יומי "+time.strftime("%d.%m")})
        out["added"]+=len(res.get("added",[]))
        for s in res.get("skipped",[]): inc(out["skip"],"דיילר:"+str(s.get("reason")))
    scanned+=last_row-a+1; nxt=last_row+1
out["next"]=nxt; out["last_row"]=LAST; out["open_after"]=count_open()
print(json.dumps(out,ensure_ascii=False))
