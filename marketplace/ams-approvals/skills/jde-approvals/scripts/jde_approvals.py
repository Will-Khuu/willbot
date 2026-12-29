#!/usr/bin/env python3
"""Pull work requests from JDE, then send a person's approvals and denials.

  python jde_approvals.py --folder F                                 checks the settings
  python jde_approvals.py --folder F pull 2026-12-01 2026-12-31      gets the requests
  python jde_approvals.py --folder F send F/approvals/<pull>         sends the decisions

Add --window to pull or send to ask for the login in a new terminal window. An
agent may start those two. A person types the password in the window that opens,
or closes it to do nothing. The password goes only to JDE: it is never saved, and
the agent hears only the results.

F is the folder that holds jde_settings.json. A pull makes a new folder in
F/approvals with pull.json (every request) and waiting.csv (those waiting for
approval). The decisions go in decisions.json in that same folder:

  [{"Order_Number": 123456, "Order_Type": "WR", "Decision": "APPROVE", "Reason": ""},
   {"Order_Number": 123457, "Order_Type": "WR", "Decision": "DENY", "Reason": "Why"}]

Only requests that were waiting in that pull can be decided, and a denial needs a
reason. The window shows each request as JDE described it. A pull is used once:
sent.txt marks that JDE may have received its decisions, and the script then
refuses it. Needs Python 3.8 or later and nothing else.

jde_settings.json looks like this:

  {
    "ais_url": "https://your-ais-server",
    "pull_orchestration": "ORCHESTRATION_NAME",
    "decide_orchestration": "ORCHESTRATION_NAME",
    "waiting_status": ["10"],
    "jde_user": "",
    "ca_file": ""
  }

The first three are required. waiting_status holds the status codes that mean
waiting for approval. While it is empty, a pull only lists the codes it found, and
nothing can be sent. ais_url must not include /jderest. jde_user saves typing your
user name. ca_file is the path to your company's root certificate, if https fails.
"allow_http": true sends the password unencrypted, so use it only on a test network.
"""
import argparse
import base64
import collections
import csv
import datetime
import getpass
import http.client
import json
import pathlib
import re
import shlex
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

TIMEOUT_SECONDS = 300
WINDOW_WAIT_SECONDS = 15 * 60
# JDE data requests stop at this many records unless Maximum Records is 0.
JDE_DEFAULT_LIMIT = 100
SCRIPT = pathlib.Path(__file__).resolve()
SETTINGS_NAME = "jde_settings.json"
DEFAULTS = {"ais_url": "", "pull_orchestration": "", "decide_orchestration": "",
            "waiting_status": [], "jde_user": "", "ca_file": "", "allow_http": False}
KEY_FIELDS = ("Order_Number", "Order_Type", "Status_Code")
SHOWN_FIELDS = ("Work_Request_Type", "Equipment_Number", "Equipment_Description",
                "Description", "Problem", "Requested_By", "Request_Date",
                "Business_Unit", "Priority", "Estimated_Cost")
OPTIONAL_FIELDS = ("Priority", "Estimated_Cost")
EXPECTED = {"APPROVE": "Approved", "DENY": "Denied"}
NOTHING_CHANGED = "Nothing was changed in JDE."
CHECK_JDE = ("Decisions may have been saved. Pull the same dates again and look at "
             "each request's status before deciding anything again.")


class Failed(Exception):
    """A problem to show the person, and to report to whoever opened the window."""


class NotRun(Failed):
    """JDE certainly didn't run the orchestration, so the same call may be made again."""


def fail(message):
    raise Failed(message)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never forward the login to another address."""
    def redirect_request(self, *args, **kwargs):
        return None


def load_settings(folder):
    try:
        given = json.loads((folder / SETTINGS_NAME).read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        fail(f"{folder / SETTINGS_NAME} is missing. The top of this file shows what goes in it.")
    except ValueError as e:
        fail(f"{SETTINGS_NAME} is not valid JSON: {e}")
    if not isinstance(given, dict):
        fail(f"{SETTINGS_NAME} must hold one JSON object.")
    unknown = sorted(set(given) - set(DEFAULTS))
    if unknown:
        fail(f"{SETTINGS_NAME} has settings this script doesn't use: "
             f"{', '.join(unknown)}. Never put a password in it.")
    settings = {**DEFAULTS, **given}
    for key, default in DEFAULTS.items():
        if type(settings[key]) is not type(default):
            fail(f"{SETTINGS_NAME}: {key} has the wrong kind of value.")
    names = settings["pull_orchestration"], settings["decide_orchestration"]
    if not all(re.fullmatch(r"[A-Za-z0-9_-]+", name) for name in names):
        fail(f"{SETTINGS_NAME}: check the two orchestration names.")
    if names[0] == names[1]:
        fail(f"{SETTINGS_NAME}: the two orchestrations can't be the same one.")
    if not all(isinstance(code, str) and code.strip() for code in settings["waiting_status"]):
        fail(f'{SETTINGS_NAME}: write waiting_status as a list of texts, like ["10"].')
    url = settings["ais_url"]
    if not url.startswith("https://") and not (
            settings["allow_http"] and url.startswith("http://")):
        fail(f"{SETTINGS_NAME}: ais_url must start with https://")
    if "/jderest" in url or "@" in url:
        fail(f"{SETTINGS_NAME}: ais_url must be only the server address, "
             "without /jderest or a login.")
    return settings


def printable(text):
    """Keep control characters in the data from changing what the person sees."""
    return "".join(c if c.isprintable() else " " for c in str(text))


def printable_lines(lines):
    return "\n".join(map(printable, lines))


def call_jde(settings, name, payload, user, password, unsure):
    """Run an orchestration. Returns its answer as text. unsure is what to say when
    JDE may have run it although no good answer came back."""
    auth = base64.b64encode(f"{user}:{password}".encode()).decode()
    request = urllib.request.Request(
        f"{settings['ais_url'].rstrip('/')}/jderest/v3/orchestrator/{name}",
        data=json.dumps(payload).encode(), method="POST",
        headers={"Content-Type": "application/json",
                 "Accept": "application/json",
                 "Authorization": "Basic " + auth})
    try:
        context = ssl.create_default_context(cafile=settings["ca_file"] or None)
    except OSError as e:
        raise NotRun(f"Could not read ca_file: {e}. {NOTHING_CHANGED}")
    opener = urllib.request.build_opener(
        NoRedirect, urllib.request.HTTPSHandler(context=context))
    try:
        with opener.open(request, timeout=TIMEOUT_SECONDS) as response:
            return response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        refused = {401: "Check the user and password.",
                   403: "Check the login and this user's permission to run it.",
                   404: "Check the server address and orchestration name."}
        try:
            detail = e.read().decode("utf-8", "replace").strip()
        except (OSError, http.client.HTTPException):
            detail = ""
        kind = NotRun if e.code in refused else Failed
        raise kind(f"JDE returned HTTP {e.code}. {refused.get(e.code, unsure)}"
                   + (f"\n{detail[:2000]}" if detail else ""))
    except (OSError, http.client.HTTPException) as e:
        reason = getattr(e, "reason", e)
        if isinstance(reason, ssl.SSLCertVerificationError):
            raise NotRun("This computer doesn't trust the server's certificate. Set ca_file "
                         f"to your company's root certificate. {NOTHING_CHANGED}")
        if isinstance(reason, (ConnectionRefusedError, socket.gaierror)):
            raise NotRun(f"Could not reach the AIS Server (VPN? port?): {reason}. {NOTHING_CHANGED}")
        fail(f"The connection to JDE failed: {reason}. {unsure}")


def parse_answer(answer, key):
    """Returns the answer and its list of records, or None for the list."""
    try:
        result = json.loads(answer)
    except ValueError:
        return None, None
    rows = result.get(key) if isinstance(result, dict) else None
    if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
        return result, None
    return result, rows


def text(value):
    return "" if value is None else str(value).strip()


def key_of(row):
    return text(row.get("Order_Number")), text(row.get("Order_Type"))


def is_waiting(settings, row):
    return text(row["Status_Code"]) in [code.strip() for code in settings["waiting_status"]]


def ask_login(settings, prompt):
    """A person types the login. Never read it from anywhere else."""
    if not sys.stdin.isatty():
        fail("This needs a terminal, so a person can type the password. "
             f"Add --window to open one. {NOTHING_CHANGED}")
    print(prompt)
    user = settings["jde_user"] or input("JDE user: ").strip()
    password = getpass.getpass(f"JDE password for {user} (nothing shows as you type): ")
    if not password:
        fail(f"Cancelled. {NOTHING_CHANGED}")
    return user, password


def tell_started(started):
    """Tell the process that opened this window that the call is about to go out."""
    if started:
        try:
            started.touch()
        except OSError:
            fail(f"Whoever opened this window stopped waiting. {NOTHING_CHANGED}")


# --- Pull -------------------------------------------------------------------

def check_pull(answer):
    """Returns the requests, or fails. A wrong list must never look like a good one."""
    result, rows = parse_answer(answer, "Requests")
    if rows is None:
        fail("JDE's answer has no list called Requests. "
             f"The start of it: {printable(answer[:300])}")
    if result.get("jde__status") != "SUCCESS":
        fail(f"JDE status is {result.get('jde__status')}, so the list may not be complete. "
             "Nothing was saved.")
    for number, row in enumerate(rows, 1):
        missing = [name for name in KEY_FIELDS if not text(row.get(name))]
        if missing:
            fail(f"Request {number} of {len(rows)} has no {', '.join(missing)}. Nothing was saved.")
    twice = [key for key, n in collections.Counter(map(key_of, rows)).items() if n > 1]
    if twice:
        fail("JDE returned some requests more than once: "
             f"{', '.join(' '.join(key) for key in twice[:10])}. Nothing was saved.")
    return rows


def pull(settings, folder, start, end, user, password):
    answer = call_jde(settings, settings["pull_orchestration"],
                      {"From_Date": start, "To_Date": end}, user, password,
                      "Nothing was saved.")
    rows = check_pull(answer)
    waiting = [row for row in rows if is_waiting(settings, row)]
    now = datetime.datetime.now()
    target = folder / "approvals" / f"{now:%Y-%m-%d_%H%M%S}"
    try:
        target.mkdir(parents=True)
        (target / "pull.json").write_text(json.dumps(
            {"from": start, "to": end, "server": settings["ais_url"],
             "pulled": f"{now:%Y-%m-%d %H:%M}", "requests": rows},
            indent=1, ensure_ascii=False), encoding="utf-8")
        with open(target / "waiting.csv", "w", newline="", encoding="utf-8-sig") as f:
            columns = list(dict.fromkeys([*KEY_FIELDS, *(k for row in waiting for k in row)]))
            writer = csv.DictWriter(f, columns)
            writer.writeheader()
            writer.writerows(waiting)
    except OSError as e:
        fail(f"Could not save the requests: {e}")
    lines = [f"{len(rows)} requests from {start} to {end}. {len(waiting)} waiting for approval."]
    counts = collections.Counter(
        (text(r["Status_Code"]), text(r.get("Status_Description"))) for r in rows)
    for (code, name), n in sorted(counts.items()):
        lines.append(f"  Status {code} {name}: {n}")
    if not settings["waiting_status"]:
        lines.append("WARNING: waiting_status is empty, so nothing counts as waiting yet.")
    absent = [name for name in SHOWN_FIELDS if name not in OPTIONAL_FIELDS
              and rows and not any(text(r.get(name)) for r in rows)]
    if absent:
        lines.append(f"WARNING: no request has {', '.join(absent)}.")
    if len(rows) == JDE_DEFAULT_LIMIT:
        lines.append(f"WARNING: exactly {JDE_DEFAULT_LIMIT} requests came back, which is JDE's default "
                     "limit. Some may be missing.")
    lines.append(f"Saved in {target}")
    return printable_lines(lines)


def run_pull(settings, folder, start, end, started):
    print(f"Server: {settings['ais_url']}")
    print(f"Get the work requests entered from {start} to {end}. This only reads.\n")
    user, password = ask_login(settings, "To cancel, press Enter without a password.")
    tell_started(started)
    print("Asking JDE...")
    return pull(settings, folder, start, end, user, password)


# --- Send -------------------------------------------------------------------

def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        fail(f"{path} is missing.")
    except ValueError as e:
        fail(f"{path} is not valid JSON: {e}")


def read_decisions(settings, target):
    """Returns (request, decision, reason) for each decision. The request comes from the
    pull, so the order, its status and what the window shows are JDE's own."""
    if not settings["waiting_status"]:
        fail(f"{SETTINGS_NAME}: waiting_status is empty. Nothing can be decided until it is set.")
    pulled = read_json(target / "pull.json")
    if pulled["server"] != settings["ais_url"]:
        fail(f"This pull came from {pulled['server']}, not from {settings['ais_url']}. Pull again.")
    requests = {key_of(row): row for row in pulled["requests"]}
    given = read_json(target / "decisions.json")
    if not isinstance(given, list) or not given or not all(isinstance(d, dict) for d in given):
        fail("decisions.json must hold a list with at least one decision.")
    decisions, seen = [], set()
    for number, item in enumerate(given, 1):
        key = key_of(item)
        where = f"Decision {number} ({' '.join(key).strip() or 'no order number'})"
        unknown = sorted(set(item) - {"Order_Number", "Order_Type", "Decision", "Reason"})
        if unknown:
            fail(f"{where} has fields this script doesn't use: {', '.join(unknown)}.")
        if key not in requests:
            fail(f"{where} is not in this pull.")
        if key in seen:
            fail(f"{where} is in the file twice.")
        seen.add(key)
        if not is_waiting(settings, requests[key]):
            fail(f"{where} was not waiting for approval in this pull.")
        if item.get("Decision") not in EXPECTED:
            fail(f"{where} must be APPROVE or DENY.")
        reason = " ".join(text(item.get("Reason")).split())
        if item["Decision"] == "DENY" and not reason:
            fail(f"{where} is a denial without a reason.")
        decisions.append((requests[key], item["Decision"], reason))
    return decisions


def show(settings, decisions):
    counts = collections.Counter(decision for _, decision, _ in decisions)
    print(f"Server: {settings['ais_url']}")
    print(f"To approve: {counts['APPROVE']}. To deny: {counts['DENY']}.")
    for number, (row, decision, reason) in enumerate(decisions, 1):
        print(f"\n  {number} of {len(decisions)}: {decision} {printable(' '.join(key_of(row)))}")
        if reason:
            print(f"    Reason: {printable(reason)}")
        for name in SHOWN_FIELDS:
            if text(row.get(name)):
                print(f"    {name.replace('_', ' ')}: {printable(text(row[name]))}")
    print()


def refuse_if_sent(target):
    if (target / "sent.txt").exists():
        fail(f"The decisions from this pull were already sent. {CHECK_JDE}")


def save_results(target, answer, rows):
    """Save JDE's answer. Returns what to tell the person."""
    try:
        (target / "result.json").write_text(answer, encoding="utf-8")
        if not rows:
            return f"JDE's full answer: {target / 'result.json'}"
        with open(target / "result.csv", "w", newline="", encoding="utf-8-sig") as f:
            writer = csv.DictWriter(f, list(dict.fromkeys(k for row in rows for k in row)))
            writer.writeheader()
            writer.writerows(rows)
        return f"Results: {target / 'result.csv'}"
    except OSError as e:
        return f"WARNING: the results could not be saved: {e}"


def report(target, decisions, answer):
    """Compare JDE's answer with each decision. By now JDE may have saved them, so never crash."""
    result, rows = parse_answer(answer, "Results")
    saved = save_results(target, answer, rows)
    if rows is None:
        fail(f"JDE's answer was not in the expected format. {CHECK_JDE}\n{saved}")
    left = list(rows)
    lines, unclear = [], []
    for row, decision, _ in decisions:
        number, kind = key_of(row)
        same = [r for r in left if key_of(r) in ((number, kind), (number, ""))]
        answers = {(text(r.get("Status")), text(r.get("Reason"))) for r in same}
        left = [r for r in left if r not in same]
        order = f"{number} {kind}"
        if len(answers) != 1:
            unclear.append(order)
            lines.append(f"  {order} {decision}: "
                         + ("JDE gave no result" if not answers else "JDE gave different results"))
            continue
        status, reason = answers.pop()
        lines.append(f"  {order} {decision}: {status or 'no status'}" + (f" ({reason})" if reason else ""))
        if status not in (EXPECTED[decision], "Skipped", "Failed"):
            unclear.append(order)
    if left:
        lines.append(f"  JDE also reported on: {', '.join(' '.join(key_of(r)) for r in left[:10])}")
        unclear += [" ".join(key_of(r)) for r in left]
    lines.append(saved)
    message = printable_lines(lines)
    if result.get("jde__status") != "SUCCESS":
        fail(f"JDE status is {result.get('jde__status')}. {CHECK_JDE}\n{message}")
    if unclear:
        fail(f"JDE's results don't match the decisions for {printable(', '.join(unclear[:10]))}. "
             f"{CHECK_JDE}\n{message}")
    return message


def send(settings, target, decisions, user, password):
    """Send the decisions once. The mark stays unless JDE certainly didn't run."""
    mark = target / "sent.txt"
    try:
        with open(mark, "x", encoding="utf-8") as f:
            f.write(f"{datetime.datetime.now():%Y-%m-%d %H:%M} sent to {settings['ais_url']} "
                    f"as {user}\n")
    except FileExistsError:
        refuse_if_sent(target)
    except OSError as e:
        fail(f"Could not write {mark}: {e}. {NOTHING_CHANGED}")
    payload = {"Decisions": [
        {"Order_Number": row["Order_Number"], "Order_Type": row["Order_Type"],
         "Decision": decision, "Reason": reason, "Expected_Status": row["Status_Code"]}
        for row, decision, reason in decisions]}
    try:
        answer = call_jde(settings, settings["decide_orchestration"], payload, user, password, CHECK_JDE)
    except NotRun:
        mark.unlink()
        raise
    except KeyboardInterrupt:
        fail(f"Stopped while sending. {CHECK_JDE}")
    return report(target, decisions, answer)


def run_send(settings, target, started):
    """Show the decisions, ask the person for the password, then send those same decisions."""
    decisions = read_decisions(settings, target)
    show(settings, decisions)
    user, password = ask_login(settings, "Typing the password sends these decisions. "
                                         "To cancel, press Enter without one.")
    tell_started(started)
    print("Sending to JDE...")
    return send(settings, target, decisions, user, password)


# --- The window -------------------------------------------------------------

def open_window(command, temp):
    """Run command in a new terminal window. Returns its process, if we can watch it."""
    if sys.platform == "win32":
        return subprocess.Popen(command, creationflags=subprocess.CREATE_NEW_CONSOLE)
    if sys.platform == "darwin":
        # Terminal runs a .command file without asking for control of other apps.
        launcher = temp / "JDE approvals.command"
        launcher.write_text("#!/bin/sh\nclear\nexec " + shlex.join(command) + "\n",
                            encoding="utf-8")
        launcher.chmod(0o700)
        subprocess.run(["open", str(launcher)], check=True)
        return None
    fail("Can't open a terminal window on this computer. Run the command without --window.")


def in_window(arguments, unsure):
    """Open the window, then wait for its outcome. The password never comes back here."""
    temp = pathlib.Path(tempfile.mkdtemp(prefix="jde_approvals_"))
    outcome, started = temp / "outcome.json", temp / "started"
    try:
        window = open_window([sys.executable, str(SCRIPT), "--outcome", str(outcome), *arguments], temp)
        print("Opened a terminal window. Waiting for the person to type the password there.",
              flush=True)
        opened = time.monotonic()
        while True:
            closed = window is not None and window.poll() is not None
            if outcome.exists():
                result = json.loads(outcome.read_text(encoding="utf-8"))
                if not result["ok"]:
                    fail(result["message"])
                return result["message"]
            running = started.exists()
            if closed:
                fail("The window was closed before it finished. "
                     + (unsure if running else NOTHING_CHANGED))
            limit = WINDOW_WAIT_SECONDS + (TIMEOUT_SECONDS + 60 if running else 0)
            if time.monotonic() - opened > limit:
                fail("Stopped waiting for the window. "
                     + (unsure if running else f"{NOTHING_CHANGED} It can't do anything any more."))
            time.sleep(0.5)
    except (OSError, subprocess.CalledProcessError) as e:
        fail(f"Could not open a terminal window: {e}")
    finally:
        shutil.rmtree(temp, ignore_errors=True)


def report_outcome(path, ok, message):
    """Tell the process that opened this window how it went. It may have stopped waiting."""
    part = path.with_suffix(".part")
    try:
        part.write_text(json.dumps({"ok": ok, "message": message}), encoding="utf-8")
        part.replace(path)
    except OSError:
        pass


def iso_date(value):
    try:
        return datetime.datetime.strptime(value, "%Y-%m-%d").strftime("%Y-%m-%d")
    except ValueError:
        raise argparse.ArgumentTypeError(f"{value} is not a date like 2026-12-31")


def run(args):
    folder = args.folder.resolve()
    settings = load_settings(folder)
    started = args.outcome and args.outcome.with_name("started")
    if not args.action:
        waiting = ", ".join(settings["waiting_status"]) or "not set yet"
        return (f"Settings are fine. {settings['pull_orchestration']} and "
                f"{settings['decide_orchestration']} on {settings['ais_url']}. "
                f"Waiting status: {waiting}")
    if args.action == "pull":
        if args.start > args.end:
            fail("The first date is after the last date.")
        if args.window:
            return in_window(["--folder", str(folder), "pull", args.start, args.end],
                             "Nothing was saved.")
        return run_pull(settings, folder, args.start, args.end, started)
    target = args.pull_folder.resolve()
    refuse_if_sent(target)
    if args.window:
        read_decisions(settings, target)
        return in_window(["--folder", str(folder), "send", str(target)], CHECK_JDE)
    return run_send(settings, target, started)


def stopped(*_):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description="Pull work requests, then send approvals and denials.")
    parser.add_argument("--folder", type=pathlib.Path, default=SCRIPT.parent,
                        help="folder that holds jde_settings.json")
    parser.add_argument("--outcome", type=pathlib.Path, help=argparse.SUPPRESS)
    actions = parser.add_subparsers(dest="action")
    pulling = actions.add_parser("pull", help="get the requests entered in a time frame")
    pulling.add_argument("start", type=iso_date, help="first day, like 2026-12-01")
    pulling.add_argument("end", type=iso_date, help="last day, like 2026-12-31")
    sending = actions.add_parser("send", help="send decisions.json from a pull's folder")
    sending.add_argument("pull_folder", type=pathlib.Path)
    for action in (pulling, sending):
        action.add_argument("--window", action="store_true",
                            help="ask for the password in a new terminal window")
    args = parser.parse_args()
    unsure = CHECK_JDE if args.action == "send" else NOTHING_CHANGED
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(errors="replace")
    # Closing the window stops the script, and that has to be reported too.
    for name in ("SIGHUP", "SIGTERM"):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), stopped)
    ok, message = False, f"The script stopped because of an unexpected problem. {unsure}"
    try:
        message = run(args)
        ok = True
    except Failed as e:
        message = str(e)
    except (KeyboardInterrupt, EOFError):
        message = (f"Stopped waiting for the window. If the password was typed there: {unsure}"
                   if getattr(args, "window", False) else f"Cancelled. {NOTHING_CHANGED}")
    finally:
        if args.outcome:
            report_outcome(args.outcome, ok, message)
    print(message if ok else "ERROR: " + message, file=sys.stdout if ok else sys.stderr)
    if args.outcome:
        try:
            input("\nPress Enter, then close this window.")
        except (KeyboardInterrupt, EOFError, OSError):
            pass
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
