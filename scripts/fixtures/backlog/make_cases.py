"""Writes four made-up exports with the real exporter's own file writer.

The CSV is the same in all four; only the guide tells them apart. Contacts no
server. Usage, from the repository root: python3 make_cases.py <new folder>
"""
import csv
import runpy
import sys
from pathlib import Path

NAME = "MOCK_WORK_ORDERS"
SETTINGS = {"approved": {NAME: "Synthetic North Mill work orders"}, "ais_url": "https://example.invalid", "environment": "synthetic"}

write_export = runpy.run_path("marketplace/ams-reporting/skills/jde-data/scripts/jde_export.py")["export"]
root = Path(sys.argv[1])
root.mkdir(parents=True)
with open(Path(__file__).with_name("orders.csv"), newline="", encoding="utf-8") as f:
    rows = list(csv.DictReader(f))
for label, more, expected in [("verified", False, 16), ("partial", True, 16), ("wrong-count", False, 17), ("unchecked", False, None)]:
    (root / label).mkdir()
    write_export(root / label / "jde_data", SETTINGS, NAME, {"rows": rows, "moreRecords": more}, expected)
