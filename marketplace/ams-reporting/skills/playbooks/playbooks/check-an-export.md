# Check an export

1. **Read the guide first**, then the CSV. If the pull made several numbered files, check each one.
2. **Judge completeness.** Report the guide's Completeness line. Exactly 100 rows suggests a record limit: ask the user to set Maximum Records to 0 in the data request and pull again. Fewer rows than expected can also mean row security hid records from that user.
3. **Profile the data with code:** rows, duplicate keys, blanks in each column, the range of each date and number, and the most common values of each code.
4. **Work out the columns** with the `ams-reporting:jde-data` skill. Tag any meaning you inferred `[CONFIRM]`.
5. **Compare with the previous export** of the same pull, if there is one. Point out a large change in the row count.
6. **Update `.agents/jde-context.md`** with column meanings and counts the user confirmed. Don't copy rows into it.

**Check:** the row count from your code matches the guide, and every problem has a count beside it.

**Reply:** whether the data is fit to use, its row count and pull time, the problems found, what reports it can and can't support, and the `[CONFIRM]` items.
