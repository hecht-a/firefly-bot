#!/usr/bin/env python3
"""
RÉFÉRENCE FONCTIONNELLE (script ntfy remplacé par le bot). Ne pas exécuter depuis ce repo.

Notifications ntfy pour Firefly III.

  firefly-notify.py alerts            -> grosses dépenses + budgets qui dépassent 80 % / 100 %
  firefly-notify.py report [YYYY-MM]  -> rapport du mois (par défaut : le mois précédent)
  firefly-notify.py triage            -> hebdo : transactions à trier + règles proposées
  firefly-notify.py suggest [--apply] -> liste les commerçants bruts récurrents (--apply crée les règles)
  ajouter --dry-run pour afficher sans envoyer

Config (variables d'environnement, ou /etc/firefly-notify.env lu automatiquement) :
  FIREFLY_URL, FIREFLY_TOKEN, NTFY_URL (ex. https://ntfy.axelhecht.fr/finances), NTFY_TOKEN (optionnel)
  ALERT_THRESHOLD (défaut 100), SAVINGS_ACCOUNTS (défaut "Livret A,Carré mauve (PEL),PEA,PER,CTO")
"""
import calendar, datetime as dt, json, os, sys, urllib.parse, urllib.request, urllib.error

# --- config -----------------------------------------------------------------
ENV_FILE = "/etc/firefly-notify.env"
if os.path.exists(ENV_FILE):
    for line in open(ENV_FILE):
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))

URL = os.environ.get("FIREFLY_URL", "").rstrip("/")
TOKEN = os.environ.get("FIREFLY_TOKEN", "")
NTFY_URL = os.environ.get("NTFY_URL", "")
NTFY_TOKEN = os.environ.get("NTFY_TOKEN", "")
THRESHOLD = float(os.environ.get("ALERT_THRESHOLD", "100"))
SAVINGS = [s.strip() for s in os.environ.get("SAVINGS_ACCOUNTS", "Livret A,Carré mauve (PEL),PEA,PER,CTO").split(",")]
STATE_FILE = "/var/lib/firefly-notify/state.json"
DRY = "--dry-run" in sys.argv
ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]


# --- helpers ----------------------------------------------------------------
def api(path, **params):
    q = urllib.parse.urlencode(params)
    req = urllib.request.Request(f"{URL}/api/v1{path}{'?' + q if q else ''}",
                                 headers={"Authorization": f"Bearer {TOKEN}", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())


def api_all(path, **params):
    """Suit la pagination."""
    out, page = [], 1
    while True:
        res = api(path, page=page, limit=100, **params)
        out += res.get("data", [])
        pag = res.get("meta", {}).get("pagination", {})
        if page >= pag.get("total_pages", 1):
            return out
        page += 1


def ntfy(title, message, priority="default", tags="", markdown=False, actions=None):
    if DRY or not NTFY_URL:
        print(f"--- [{priority}] {title}\n{message}\n")
        for a in actions or []:
            print(f"    [{a['label']}] {a['url']}")
        return
    # Publication JSON : gère proprement l'UTF-8 et les emojis dans le titre
    base, topic = NTFY_URL.rstrip("/").rsplit("/", 1)
    prio = {"min": 1, "low": 2, "default": 3, "high": 4, "max": 5}[priority]
    body = {"topic": topic, "title": title, "message": message, "priority": prio, "markdown": markdown}
    if tags:
        body["tags"] = tags.split(",")
    if actions:
        body["actions"] = [dict(action="view", clear=False, **a) for a in actions]
    headers = {"Content-Type": "application/json"}
    if NTFY_TOKEN:
        headers["Authorization"] = f"Bearer {NTFY_TOKEN}"
    urllib.request.urlopen(urllib.request.Request(base, data=json.dumps(body).encode(), headers=headers), timeout=15)


def eur(x):
    return f"{x:,.2f} €".replace(",", " ").replace(".", ",")


def load_state():
    try:
        return json.load(open(STATE_FILE))
    except Exception:
        return {"seen": [], "budget_alerts": {}}


def save_state(s):
    if DRY:
        return
    os.makedirs(os.path.dirname(STATE_FILE), exist_ok=True)
    json.dump(s, open(STATE_FILE, "w"))


def month_bounds(year, month):
    last = calendar.monthrange(year, month)[1]
    return dt.date(year, month, 1), dt.date(year, month, last)


def insight(kind, start, end):
    """Liste [{name, amount}] (montants positifs) depuis l'API insight."""
    try:
        rows = api(f"/insight/{kind}", start=start.isoformat(), end=end.isoformat())
    except urllib.error.HTTPError:
        return []
    return [{"name": r.get("name") or "(sans nom)", "amount": abs(float(r.get("difference_float") or 0))} for r in rows]


def total(kind, start, end):
    return sum(r["amount"] for r in insight(kind, start, end))


# --- alertes ----------------------------------------------------------------
def alerts():
    state = load_state()
    today = dt.date.today()
    seen = set(state.get("seen", []))

    # 1. Grosses dépenses (7 derniers jours, jamais signalées)
    groups = api_all("/transactions", type="withdrawal",
                     start=(today - dt.timedelta(days=7)).isoformat(), end=today.isoformat())
    for g in groups:
        for t in g["attributes"]["transactions"]:
            jid = str(t["transaction_journal_id"])
            amount = abs(float(t["amount"]))
            if jid in seen:
                continue
            seen.add(jid)
            if amount >= THRESHOLD:
                budget = t.get("budget_name") or "sans budget"
                ntfy(f"💸 {eur(amount)} - {t['description']}",
                     f"{t['date'][:10]} · {t.get('destination_name') or ''} · {budget}", "default", "money_with_wings")
    state["seen"] = sorted(seen, key=int)[-2000:]

    # 2. Budgets du mois
    start, _ = month_bounds(today.year, today.month)
    key = today.strftime("%Y-%m")
    done = state.setdefault("budget_alerts", {}).setdefault(key, {})
    for b in api_all("/budgets", start=start.isoformat(), end=today.isoformat()):
        name = b["attributes"]["name"]
        spent = sum(abs(float(s["sum"])) for s in b["attributes"].get("spent") or [])
        limits = api(f"/budgets/{b['id']}/limits", start=start.isoformat(), end=today.isoformat()).get("data", [])
        limit = sum(float(l["attributes"]["amount"]) for l in limits)
        if limit <= 0:
            continue
        pct = spent / limit * 100
        level = 100 if pct >= 100 else 80 if pct >= 80 else 0
        if level and done.get(name, 0) < level:
            done[name] = level
            prio = "high" if level == 100 else "default"
            emoji = "🔴" if level == 100 else "🟠"
            ntfy(f"{emoji} Budget {name} : {pct:.0f} %",
                 f"{eur(spent)} dépensés sur {eur(limit)} ({eur(limit - spent)} restants)", prio, "chart_with_upwards_trend")
    # garde seulement les 3 derniers mois
    state["budget_alerts"] = dict(sorted(state["budget_alerts"].items())[-3:])
    save_state(state)


# --- rapport mensuel ----------------------------------------------------------
def savings(start, end):
    accounts = {a["attributes"]["name"]: a["id"] for a in api_all("/accounts", type="asset")}
    net = 0.0
    for name in SAVINGS:
        aid = accounts.get(name)
        if not aid:
            continue
        for g in api_all(f"/accounts/{aid}/transactions", type="transfer",
                         start=start.isoformat(), end=end.isoformat()):
            for t in g["attributes"]["transactions"]:
                a = abs(float(t["amount"]))
                # transferts entre deux comptes d'épargne : neutres
                if t["destination_name"] in SAVINGS and t["source_name"] in SAVINGS:
                    continue
                net += a if str(t["destination_id"]) == str(aid) else -a
    return net


def report():
    today = dt.date.today()
    if ARGS[1:]:
        y, m = map(int, ARGS[1].split("-"))
    else:
        first = today.replace(day=1) - dt.timedelta(days=1)
        y, m = first.year, first.month
    start, end = month_bounds(y, m)
    py, pm = (y, m - 1) if m > 1 else (y - 1, 12)
    pstart, pend = month_bounds(py, pm)

    income = total("income/total", start, end)
    expenses = total("expense/total", start, end)
    p_expenses = total("expense/total", pstart, pend)
    saved = savings(start, end)

    budgets = {r["name"]: r["amount"] for r in insight("expense/budget", start, end)}
    nob = total("expense/no-budget", start, end)
    if nob:
        budgets["(sans budget)"] = nob
    p_budgets = {r["name"]: r["amount"] for r in insight("expense/budget", pstart, pend)}
    top = sorted(insight("expense/expense", start, end), key=lambda r: -r["amount"])[:5]

    def delta(cur, prev):
        if not prev:
            return ""
        d = round((cur - prev) / prev * 100)
        return " (=)" if d == 0 else f" ({'+' if d > 0 else ''}{d} %)"

    mois = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août",
            "septembre", "octobre", "novembre", "décembre"][m - 1]
    lines = [
        f"**Revenus** : {eur(income)}",
        f"**Dépenses** : {eur(expenses)}{delta(expenses, p_expenses)}",
        f"**Épargne** : {eur(saved)}" + (f" ({saved / income * 100:.0f} % des revenus)" if income else ""),
        f"**Solde du mois** : {eur(income - expenses)}",
        "",
        "**Par budget**",
    ]
    for name, amt in sorted(budgets.items(), key=lambda kv: -kv[1]):
        lines.append(f"- {name} : {eur(amt)}{delta(amt, p_budgets.get(name))}")
    if top:
        lines += ["", "**Top dépenses**"] + [f"- {r['name']} : {eur(r['amount'])}" for r in top]

    ntfy(f"📊 Bilan {mois} {y}", "\n".join(lines), "default", "bar_chart", markdown=True)


# --- hygiène des données ------------------------------------------------------
RAW_PREFIXES = ("PAIEMENT PAR CARTE", "PRELEVEMENT", "VIREMENT", "REGLEMENT", "AVOIR CARTE", "COTISATION")
CB_PREFIX = "PAIEMENT PAR CARTE X3531 "


def is_raw(desc):
    return desc.upper().startswith(RAW_PREFIXES)


def merchant(desc):
    """'PAIEMENT PAR CARTE X3531 RELAIS CHAMP DU ROY  24/11' -> 'RELAIS CHAMP DU ROY'"""
    if not desc.startswith(CB_PREFIX):
        return None
    m = desc[len(CB_PREFIX):].strip()
    parts = m.rsplit(" ", 1)
    if len(parts) == 2 and len(parts[1]) == 5 and parts[1][2] == "/":
        m = parts[0]
    return " ".join(m.split())


def search_link(query):
    return f"{URL}/search?search={urllib.parse.quote(query)}"


def fetch(days, types=("withdrawal", "deposit")):
    today = dt.date.today()
    out = []
    for ty in types:
        for g in api_all("/transactions", type=ty, start=(today - dt.timedelta(days=days)).isoformat(),
                         end=today.isoformat()):
            for t in g["attributes"]["transactions"]:
                t["_group"] = g["id"]
                out.append(t)
    return out


def suggestions(days=120, min_count=2):
    counts = {}
    for t in fetch(days, ("withdrawal",)):
        m = merchant(t["description"])
        if m:
            c = counts.setdefault(m, [0, 0.0])
            c[0] += 1
            c[1] += abs(float(t["amount"]))
    return sorted(((m, n, tot) for m, (n, tot) in counts.items() if n >= min_count), key=lambda x: -x[1])


def triage():
    days = 60
    since = (dt.date.today() - dt.timedelta(days=days)).isoformat()
    txs = fetch(days)
    no_budget = [t for t in txs if t["type"] == "withdrawal" and not t.get("budget_id")]
    raw = [t for t in txs if is_raw(t["description"])]
    unknown = [t for t in txs if t.get("destination_name") == "(unknown destination)"
               or t.get("source_name") == "(unknown source)"]
    sugg = suggestions()

    if not (no_budget or raw or sugg):
        ntfy("🧹 Firefly : rien à trier", f"Tout est propre sur les {days} derniers jours.", "low", "sparkles")
        return

    lines = [f"Sur les {days} derniers jours :",
             f"- **{len(no_budget)}** dépense(s) sans budget",
             f"- **{len(raw)}** libellé(s) brut(s) de la banque",
             f"- **{len(unknown)}** sans compte de destination/source"]
    if no_budget:
        lines += ["", "**Sans budget (les plus grosses)**"]
        for t in sorted(no_budget, key=lambda t: -abs(float(t["amount"])))[:8]:
            lines.append(f"- {t['date'][:10]} · {eur(abs(float(t['amount'])))} · {t['description'][:45]}")
    if sugg:
        lines += ["", "**Commerçants sans règle**"]
        for m, n, tot in sugg[:8]:
            lines.append(f"- {m} ×{n} ({eur(tot)})")
        lines.append("→ `firefly-notify.py suggest --apply` pour créer les règles")

    actions = []
    if no_budget:
        actions.append(dict(label="Sans budget", url=search_link(f"has_no_budget:true type:withdrawal date_after:{since}")))
    if raw:
        actions.append(dict(label="Libellés bruts", url=search_link(f'description_starts:"PAIEMENT PAR CARTE" date_after:{since}')))
    total_todo = len({id(t) for t in no_budget + raw})  # sans compter deux fois
    ntfy(f"🧹 Firefly : {total_todo} transaction(s) à trier", "\n".join(lines), "low", "broom",
         markdown=True, actions=actions)


def api_post(path, body):
    req = urllib.request.Request(f"{URL}/api/v1{path}", data=json.dumps(body).encode(), method="POST",
                                 headers={"Authorization": f"Bearer {TOKEN}", "Accept": "application/json",
                                          "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())


def suggest():
    apply = "--apply" in sys.argv
    sugg = suggestions()
    if not sugg:
        print("Aucun commerçant brut récurrent : rien à proposer.")
        return
    gid = None
    if apply and not DRY:
        groups = {g["attributes"]["title"]: g["id"] for g in api_all("/rule-groups")}
        gid = groups.get("Libellés") or api_post("/rule-groups", {"title": "Libellés", "active": True})["data"]["id"]
    for m, n, tot in sugg:
        clean = m.title()
        print(f"{'+' if apply else '?'} {m:<30} ×{n:<3} {eur(tot):>12}  ->  {clean}")
        if gid:
            api_post("/rules", dict(
                title=f"{clean} (paiement {m})", rule_group_id=gid, trigger="store-journal", active=True,
                strict=True, stop_processing=True,
                triggers=[dict(type="description_starts", value="PAIEMENT PAR CARTE", active=True, stop_processing=False, prohibited=False),
                          dict(type="description_contains", value=m, active=True, stop_processing=False, prohibited=False)],
                actions=[dict(type="set_destination_account", value=clean, active=True, stop_processing=False),
                         dict(type="set_description", value=clean, active=True, stop_processing=False)]))
    if apply:
        print("\nRègles créées dans 'Libellés'. Renomme-les dans Firefly si besoin, ajoute-leur un budget"
              " via le groupe Budgets, puis applique 'Libellés' à l'historique.")
    else:
        print("\nRelance avec --apply pour créer ces règles de renommage.")


if __name__ == "__main__":
    if not URL or not TOKEN:
        sys.exit("FIREFLY_URL et FIREFLY_TOKEN requis (env ou /etc/firefly-notify.env)")
    cmd = ARGS[0] if ARGS else ""
    if cmd == "alerts":
        alerts()
    elif cmd == "report":
        report()
    elif cmd == "triage":
        triage()
    elif cmd == "suggest":
        suggest()
    else:
        sys.exit(__doc__)
