#!/usr/bin/env python3
"""Send a work request CSV to JDE, which creates one work request per valid row.

  python jde_create_wr.py --folder F                 checks the settings
  python jde_create_wr.py --folder F FILE            asks for the login here
  python jde_create_wr.py --folder F FILE --window   asks in a new terminal window

F is the folder that holds jde_settings.json. FILE is the CSV. The orchestration
checks every row, skips duplicates of open work requests, and reports the rows it
rejected. This script shows the rows, asks for the password, uploads the file in
one call, and saves JDE's answer next to the CSV.

An agent may start this with --window. A person checks the rows and types the
password in the window that opens, or closes it to send nothing. The password
goes only to JDE: it is never saved, and the agent hears only the results.

A file is sent once. FILE_sent.txt beside it marks that JDE may have received it,
and the script then refuses that file. Needs Python 3.8 or later and nothing else.

jde_settings.json looks like this:

  {
    "ais_url": "https://your-ais-server",
    "environment": "development",
    "orchestration": "ORCHESTRATION_NAME",
    "jde_user": "",
    "ca_file": ""
  }

The first three are required. ais_url must not include /jderest. jde_user saves
typing your user name. ca_file is the path to your company's root certificate, if
https fails. "allow_http": true sends the password unencrypted, so use it only on
a test network.
"""
import argparse
import base64
import csv
import datetime
import getpass
import http.client
import io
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
import uuid

TIMEOUT_SECONDS = 300
WINDOW_WAIT_SECONDS = 15 * 60
SCRIPT = pathlib.Path(__file__).resolve()
SETTINGS_NAME = "jde_settings.json"
DEFAULTS = {"ais_url": "", "environment": "", "orchestration": "", "jde_user": "",
            "ca_file": "", "allow_http": False}
NOTHING_SENT = "Nothing was sent to JDE."
CHECK_JDE = ("Work requests may have been created. Look at the open work requests "
             "in JDE before sending this file again.")


class Failed(Exception):
    """A problem to show the person, and to report to whoever opened the window."""


class NotCreated(Failed):
    """JDE certainly created nothing, so the same file may be sent again."""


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
    if not settings["environment"].strip():
        fail(f"{SETTINGS_NAME}: environment must say development, test or production.")
    if not re.fullmatch(r"[A-Za-z0-9_-]+", settings["orchestration"]):
        fail(f"{SETTINGS_NAME}: check the orchestration name.")
    url = settings["ais_url"]
    if not url.startswith("https://") and not (
            settings["allow_http"] and url.startswith("http://")):
        fail(f"{SETTINGS_NAME}: ais_url must start with https://")
    if "/jderest" in url or "@" in url:
        fail(f"{SETTINGS_NAME}: ais_url must be only the server address, "
             "without /jderest or a login.")
    return settings


def read_rows(data):
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        fail("Save the CSV as UTF-8 (in Excel: CSV UTF-8).")
    rows = [r for r in csv.reader(io.StringIO(text, newline=""))
            if any(c.strip() for c in r)]
    if len(rows) < 2:
        fail("The CSV has no work requests under its header row.")
    return rows


def printable(text):
    """Keep control characters in the data from changing what the person sees."""
    return "".join(c if c.isprintable() else " " for c in str(text))


def show(path, settings, rows):
    header, body = rows[0], rows[1:]
    print(f"File: {path}")
    print(f"Server: {settings['ais_url']} ({settings['environment'].upper()})")
    print(f"Work requests to create: {len(body)}")
    for number, cells in enumerate(body, 1):
        print(f"\n  {number} of {len(body)}")
        for i, value in enumerate(cells):
            if value.strip():
                name = header[i] if i < len(header) else "(no column name)"
                print(f"    {printable(name)}: {printable(value)}")
    print()


def multipart(filename, data):
    boundary = uuid.uuid4().hex
    body = (f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; '
            f'filename="{filename}"\r\n'
            "Content-Type: text/csv\r\n\r\n").encode() + data + (
            f"\r\n--{boundary}--\r\n").encode()
    return body, f"multipart/form-data; boundary={boundary}"


def call_jde(settings, filename, data, user, password):
    """Upload the file. Returns JDE's answer as text."""
    auth = base64.b64encode(f"{user}:{password}".encode()).decode()
    body, content_type = multipart(filename, data)
    request = urllib.request.Request(
        f"{settings['ais_url'].rstrip('/')}/jderest/v3/orchestrator/{settings['orchestration']}",
        data=body, method="POST",
        headers={"Content-Type": content_type,
                 "Accept": "application/json",
                 "Authorization": "Basic " + auth})
    try:
        context = ssl.create_default_context(cafile=settings["ca_file"] or None)
    except OSError as e:
        raise NotCreated(f"Could not read ca_file: {e}. {NOTHING_SENT}")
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
        kind = NotCreated if e.code in refused else Failed
        raise kind(f"JDE returned HTTP {e.code}. {refused.get(e.code, CHECK_JDE)}"
                   + (f"\n{detail[:2000]}" if detail else ""))
    except (OSError, http.client.HTTPException) as e:
        reason = getattr(e, "reason", e)
        if isinstance(reason, ssl.SSLCertVerificationError):
            raise NotCreated("This computer doesn't trust the server's certificate. Set ca_file "
                             f"to your company's root certificate. {NOTHING_SENT}")
        if isinstance(reason, (ConnectionRefusedError, socket.gaierror)):
            raise NotCreated(f"Could not reach the AIS Server (VPN? port?): {reason}. {NOTHING_SENT}")
        fail(f"The connection to JDE failed: {reason}. {CHECK_JDE}")


def save(path, answer, rows):
    """Save JDE's answer next to the CSV. Returns what to tell the person."""
    stem = path.with_name(f"{path.stem}_result_{datetime.datetime.now():%Y%m%d_%H%M%S}")
    try:
        stem.with_suffix(".json").write_text(answer, encoding="utf-8")
        if not rows:
            return f"JDE's full answer: {stem.with_suffix('.json')}"
        columns = list(dict.fromkeys(k for row in rows for k in row))
        with open(stem.with_suffix(".csv"), "w", newline="", encoding="utf-8-sig") as f:
            writer = csv.DictWriter(f, columns)
            writer.writeheader()
            writer.writerows(rows)
        return f"Results: {stem.with_suffix('.csv')}"
    except OSError as e:
        return f"WARNING: the results could not be saved: {e}"


def report(path, answer):
    """Read JDE's answer. By now it may have created work requests, so never crash."""
    try:
        result = json.loads(answer)
    except ValueError:
        result = None
    rows = result.get("Results") if isinstance(result, dict) else None
    if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
        fail(f"JDE's answer was not in the expected format. {CHECK_JDE}\n"
             + save(path, answer, []))
    lines = [str(result.get("Summary", "JDE sent no summary."))]
    for row in rows:
        reason = f": {row['Reason']}" if row.get("Reason") else ""
        lines.append(f"  Row {row.get('Row', '?')} {row.get('Status', '')}{reason}")
    lines.append(save(path, answer, rows))
    message = "\n".join(lines)
    if result.get("jde__status") != "SUCCESS":
        fail(f"JDE status is {result.get('jde__status')}. {CHECK_JDE}\n{message}")
    return message


def sent_mark(path):
    return path.with_name(f"{path.stem}_sent.txt")


def refuse_if_sent(path):
    if sent_mark(path).exists():
        fail(f"{path.name} was already sent. {CHECK_JDE} "
             "Put only the rows that are still needed in a new file.")


def upload(path, settings, data, user, password):
    """Send the file once. The mark stays unless JDE certainly created nothing."""
    mark = sent_mark(path)
    try:
        with open(mark, "x", encoding="utf-8") as f:
            f.write(f"{datetime.datetime.now():%Y-%m-%d %H:%M} sent to {settings['ais_url']} "
                    f"({settings['environment']})\n")
    except FileExistsError:
        refuse_if_sent(path)
    except OSError as e:
        fail(f"Could not write {mark}: {e}. {NOTHING_SENT}")
    try:
        answer = call_jde(settings, path.name, data, user, password)
    except NotCreated:
        mark.unlink()
        raise
    except KeyboardInterrupt:
        fail(f"Stopped while sending. {CHECK_JDE}")
    return report(path, answer)


def send(path, settings, sending):
    """Show the rows, ask the person for the password, then send those same rows."""
    data = path.read_bytes()
    rows = read_rows(data)
    show(path, settings, rows)
    if not sys.stdin.isatty():
        fail("This needs a terminal, so a person can type the password. "
             f"Add --window to open one. {NOTHING_SENT}")
    print(f"Typing the password sends these rows to {settings['environment'].upper()}. "
          "To cancel, press Enter without one.")
    user = settings["jde_user"] or input("JDE user: ").strip()
    password = getpass.getpass(f"JDE password for {user} (nothing shows as you type): ")
    if not password:
        fail(f"Cancelled. {NOTHING_SENT}")
    if sending:
        try:
            sending.touch()
        except OSError:
            fail(f"Whoever opened this window stopped waiting. {NOTHING_SENT}")
    print("Sending to JDE...")
    return upload(path, settings, data, user, password)


def open_window(command, temp):
    """Run command in a new terminal window. Returns its process, if we can watch it."""
    if sys.platform == "win32":
        return subprocess.Popen(command, creationflags=subprocess.CREATE_NEW_CONSOLE)
    if sys.platform == "darwin":
        # Terminal runs a .command file without asking for control of other apps.
        launcher = temp / "JDE work requests.command"
        launcher.write_text("#!/bin/sh\nclear\nexec " + shlex.join(command) + "\n",
                            encoding="utf-8")
        launcher.chmod(0o700)
        subprocess.run(["open", str(launcher)], check=True)
        return None
    fail("Can't open a terminal window on this computer. Run the command without --window.")


def send_in_window(folder, path):
    """Open the window, then wait for its outcome. The password never comes back here."""
    read_rows(path.read_bytes())
    temp = pathlib.Path(tempfile.mkdtemp(prefix="jde_create_wr_"))
    outcome, sending = temp / "outcome.json", temp / "sending"
    try:
        window = open_window(
            [sys.executable, str(SCRIPT), "--folder", str(folder), str(path),
             "--outcome", str(outcome)], temp)
        print("Opened a terminal window. Waiting for the person to check the rows "
              "and type the password there.", flush=True)
        started = time.monotonic()
        while True:
            closed = window is not None and window.poll() is not None
            if outcome.exists():
                result = json.loads(outcome.read_text(encoding="utf-8"))
                if not result["ok"]:
                    fail(result["message"])
                return result["message"]
            sent = sending.exists()
            if closed:
                fail("The window was closed before it finished. "
                     + (CHECK_JDE if sent else NOTHING_SENT))
            limit = WINDOW_WAIT_SECONDS + (TIMEOUT_SECONDS + 60 if sent else 0)
            if time.monotonic() - started > limit:
                fail("Stopped waiting for the window. "
                     + (CHECK_JDE if sent else f"{NOTHING_SENT} It can't send any more."))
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


def run(args):
    folder = args.folder.resolve()
    settings = load_settings(folder)
    if not args.csv:
        return (f"Settings are fine. {settings['orchestration']} on {settings['ais_url']} "
                f"({settings['environment']})")
    path = args.csv.resolve()
    if not path.is_file():
        fail(f"No file at {path}")
    if path.suffix.lower() != ".csv":
        fail("The file name must end in .csv, or JDE won't pick it up.")
    refuse_if_sent(path)
    if args.window:
        return send_in_window(folder, path)
    return send(path, settings, args.outcome and args.outcome.with_name("sending"))


def stopped(*_):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description="Create JDE work requests from a CSV.")
    parser.add_argument("csv", type=pathlib.Path, nargs="?")
    parser.add_argument("--folder", type=pathlib.Path, default=SCRIPT.parent,
                        help="folder that holds jde_settings.json")
    parser.add_argument("--window", action="store_true",
                        help="ask for the password in a new terminal window")
    parser.add_argument("--outcome", type=pathlib.Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(errors="replace")
    # Closing the window stops the script, and that has to be reported too.
    for name in ("SIGHUP", "SIGTERM"):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), stopped)
    ok, message = False, f"The script stopped because of an unexpected problem. {CHECK_JDE}"
    try:
        message = run(args)
        ok = True
    except Failed as e:
        message = str(e)
    except (KeyboardInterrupt, EOFError):
        message = ("Stopped waiting for the window. If the password was typed there, "
                   "check JDE before sending this file again." if args.window
                   else f"Cancelled. {NOTHING_SENT}")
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
