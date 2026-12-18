"""Pull the SFG routes pull_all.py misses -> data/<name>.json (+ .csv for rows).
Drop next to pull_all.py in the clone and add "pull_extra.py" to STEPS in refresh.py.

    $env:SFG_TOKEN="..."; python pull_extra.py

Read-only: GET only. Never calls save/upsert/delete/erp-date/mark/send routes.
Passwords: list_users rows are stripped of every *password* field before saving.
"""
import os, csv, json, sys
import requests

BASE = "https://laser-sfg.duckdns.org"
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "data")
os.makedirs(OUT, exist_ok=True)

# name -> (path, params)
ROUTES = {
    # Request Prod Order / Offer / PO approval pages (SFG page 20)
    "request-prod-order":   ("/request-prod-order", {}),
    "request-for-offer":    ("/request-for-offer", {}),
    "request-po-approval":  ("/request-po-approval", {}),
    "req-mc-erp-date":      ("/req-mc-erp-date", {}),
    # Users, roles, view_filter, input_rights (ACCESS_ACTIONS ids)
    "users":                ("/input-api", {"action": "list_users"}),
    # Sheet masters SFG reads through /feed?tab=
    "eqpt_master":          ("/feed", {"format": "json", "tab": "EQPT_MASTER"}),
    "sfg_level_master":     ("/feed", {"format": "json", "tab": "SFG LEVEL MASTER MANUAL"}),
    "team_master_manpower": ("/feed", {"format": "json", "tab": "TEAM MASTER_MANPOWER"}),
    # Apps Script actions on /feed
    "manpower_allocations": ("/feed", {"action": "list_allocations"}),
    "mc_status_inputs":     ("/feed", {"action": "list_mc_status_inputs"}),
    # Saved queries catalog (names, params, schedules)
    "oracle_queries":       ("/oracle/queries", {}),
}

def rows_of(j):
    if isinstance(j, dict):
        for k in ("rows", "data", "records", "users", "allocations", "queries"):
            if isinstance(j.get(k), list): return j[k]
    if isinstance(j, list): return j
    return None

def strip_passwords(j):
    rows = rows_of(j) or []
    for r in rows:
        if isinstance(r, dict):
            for k in [k for k in r if "password" in k.lower()]: del r[k]
    return j

def main():
    token = os.environ.get("SFG_TOKEN", "")
    if not token:
        sys.exit("ERROR: SFG_TOKEN not set.")
    h = {"x-auth-token": token}
    failed = 0
    for name, (path, params) in ROUTES.items():
        try:
            r = requests.get(BASE + path, headers=h, params={**params, "_": "1"}, timeout=90)
            r.raise_for_status()
            j = r.json()
        except Exception as e:
            print(f"SKIP {name:24} {str(e)[:80]}"); failed += 1; continue
        if name == "users": j = strip_passwords(j)
        with open(os.path.join(OUT, name + ".json"), "w", encoding="utf-8") as f:
            json.dump(j, f, ensure_ascii=False)
        rows = rows_of(j)
        note = ""
        if rows and all(isinstance(x, dict) for x in rows):
            cols = list({k for row in rows for k in row})
            with open(os.path.join(OUT, name + ".csv"), "w", newline="", encoding="utf-8") as f:
                w = csv.DictWriter(f, fieldnames=cols); w.writeheader(); w.writerows(rows)
            note = f"{len(rows)} rows -> csv"
        print(f"OK   {name:24} {note}")
    print(f"\nSaved to {OUT} ({failed} skipped)")

if __name__ == "__main__":
    main()
