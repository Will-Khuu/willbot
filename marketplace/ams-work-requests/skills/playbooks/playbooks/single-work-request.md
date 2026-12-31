---
role: judgment and prose
---

# Single work request

The user wants one work request. Walk them through it with question cards, a few questions at a time, so they never have to know the form.

1. **Start from what they already said.** Fill in what their message, an attached photo or `.agents/work-request-context.md` settles. Never ask for it again. If they gave everything, skip to step 6.
2. **Round 1, the fault.** Ask what is still open, on one card:
   - **Which equipment is it?** Offer matching nicknames from the context file and equipment from recent batches, each with its number. If there are none, offer "I have the number", to type under Other, and "I don't know the number".
   - **What is happening?** Offer "It has stopped", "It runs, but something is wrong" and "Something is damaged or leaking". They can type their own words under Other.
   - **Could someone get hurt?** Offer "No", "Yes, there is a risk" and "Someone was hurt, or nearly".
3. **Act on the answers first.** If someone could get hurt, follow "Safety first" in `SKILL.md` before the next card. If they don't know the number, ask for the name, the place or the tag on the machine, and look for it in the context file and earlier batches. If it still isn't clear, say that JDE needs the number and who could know it, and stop there. Never send without it.
4. **Round 2, the details.** Ask what is still open, on one card:
   - **What exactly did you see?** Offer 2 or 3 likely descriptions that fit their answers. Never put a detail in the work request that they didn't choose or type.
   - **Which type is it?** Put the one that fits their answers and the context file first, and say in a few words what each type means. The meanings are in the `ams-work-requests:jde-work-requests` skill.
   - **When was it noticed?** Offer today and yesterday, with their dates.
   - **Who is the contact?** Offer the usual contact from the context file and "No contact", if the template lets it be blank.
5. **Round 3, only if needed.** Ask about any other column the template requires, or an answer that was unclear or contradicts another one. Don't ask about optional columns one by one.
6. **Write the description yourself** from their answers, within the limits, and show it on the approval card. They can change it there.
7. **Go on with step 3 of the Create work requests playbook:** look for repeats, write the file, check it, ask for approval with the row inside the card, and send. One row needs no fresh checker.
8. **If more faults come up on the way,** finish these questions, then ask whether to add them to the same file. For several at once, use the Create work requests playbook.

**Check:** every value in the row came from the user, their source or the context file, and no question was asked twice.

**Reply:** while asking, only the card, with one line before it if something needs explaining. After the send, whether it was created, the work request number if JDE gave one, or the reason it was rejected.
