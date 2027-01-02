#!/usr/bin/env python3
"""Open a finished HTML report in the user's browser.

  python open_report.py <path to the report>
"""
import pathlib
import sys
import webbrowser

if len(sys.argv) != 2:
    sys.exit("Give the path of one report.")
report = pathlib.Path(sys.argv[1]).resolve()
if report.suffix.lower() != ".html" or not report.is_file():
    sys.exit(f"Not opened: {report} is not an HTML file.")
if not webbrowser.open(report.as_uri()):
    sys.exit("Not opened: no browser was found.")
print(f"Opened {report.name} in the browser.")
