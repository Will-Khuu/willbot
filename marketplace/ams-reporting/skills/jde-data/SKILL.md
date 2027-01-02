---
name: jde-data
description: How to read JD Edwards EnterpriseOne exports without misreading dates, amounts, codes or keys, plus the export script itself. Load it before reading or calculating from a file in jde_data, and before setting up or starting a pull.
user-invocable: false
---

# Reading JDE data

`scripts/jde_export.py`, beside this file, is the export script. Run it where it is, only as the Request a pull and Set up playbooks say. Never copy or change it.

What AMS confirmed in `.agents/jde-context.md` beats this page. Sites set up JDE differently, so treat everything here as something to test on the export, not as fact about AMS.

## Reading the CSV

- Read it as UTF-8 with a byte-order mark: `encoding="utf-8-sig"` in Python.
- Read every column as text, then convert the ones you calculate with. Converting everything drops leading zeros from codes such as company `00001`.
- A blank JDE text field can hold spaces. Trim before you compare, count blanks or join.
- Business units (MCU) are often padded with spaces on the left. Trim both sides.

## Column names

Depending on the pull, a column may be headed with its data item (`AN8`), its table and item (`F0101_AN8`) or a plain description. In the database, a prefix comes before the item: F0101 uses `AB`, so `ABAN8` is AN8.

| Item | Usual meaning |
|---|---|
| AN8 | Address book number, the key of F0101 |
| ALPH | Alpha name |
| AT1 | Search type. Often C for customer, V for supplier, E for employee |
| MCU | Business unit |
| CO | Company |

Check any other item with the user before you rely on it.

## Values to test before you calculate

| Kind | The risk | The test |
|---|---|---|
| Dates | JDE can store a date as CYYDDD: century (0 is 1900s, 1 is 2000s), year, day of the year. `126001` is 2026-01-01. An export may hold that or a normal date | Look at the range. Six digits starting with 1 is probably CYYDDD. 0 or blank means no date |
| Amounts and quantities | Tables store numbers without the decimal point, so 12345 may mean 123.45 | Ask the user to look up one record on screen and compare |
| Currency | One column can mix currencies | Never add amounts until you know there is one currency |
| Codes | Meanings are in AMS's own code tables (UDCs), and differ by site | Ask for the meaning. Show the raw code until it's confirmed |
| Status | "Open" or "active" isn't one field everywhere | Agree on the definition and save it |

Until a test settles it, tag the reading `[CONFIRM]` in the report.

## Completeness

- Exactly 100 rows is probably the default record limit.
- "No problem detected" in the guide means only that nothing looked wrong. That is enough to go on. Never ask the user for a count from JDE, and never claim that the export is proven complete.
- Row security hides records without an error, so two users can get different counts.
- A pull shows the moment it ran. Two pulls taken at different times can disagree.

## Repeated rows

Count rows that are identical in every column once. Say how many there were, and what the total would be if they were separate records. If only the key repeats, the key is probably missing a column, such as the order type, so keep both rows and say so.

## Joining exports

Check that the key is unique on the side you expect. Count rows before and after, and report the rows that didn't match. Never join exports from different environments.
