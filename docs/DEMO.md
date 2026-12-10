# Demo video script (~4 minutes)

Set up beforehand: two browser profiles (or one normal and one private window), a real contract-style PDF
with a table, and a second edited copy of it with one changed figure (for example the notice period).

1. **Sign up** (15s). Point out the line under the form: documents are private, and deleting is real.
2. **Upload the PDF** (30s). It shows "Reading document…", then ready with a page count. Expand it to show
   the overview and suggested questions ("I don't always know what's in them"). Click
   **View extracted text** and scroll to a table: rows come through as columns, not word soup.
3. **Ask a table question** (40s), e.g. "What does maintenance cost per month?". The answer streams with
   a [1] chip. Click it: the exact passage opens with page and version, and the table renders as a table.
   Click **Open the PDF at page N**.
4. **Ask something that isn't in the document** (20s): "Not found in your documents", with no guess.
5. **Ask a follow-up** (20s): "and what about installation?". It is resolved from context but still cited.
6. **Upload the edited copy with the same name** (40s). Choose **Replace with new version**. Ask the same
   question: the answer now cites v2 with the new figure. Scroll up: the old answer's source is tagged
   "older version".
7. **Privacy** (20s). In the second window, sign up as another user and ask the same question: "not found".
   Nothing from the first account is reachable.
8. **Delete the document** (20s). The confirmation lists what will be removed. After deleting, the toast says
   how many answers were removed, and the chat shows them as redacted.

## The decision I'd defend hardest

**The model is never trusted to be the judge of its own answer.**

The model only ever sees the retrieved passages and a standalone question, never the chat history and never
its own earlier answers. After it answers, plain code checks the result:

- citations to passages it wasn't given are removed;
- an answer with no citation is flagged;
- any number, date or amount that doesn't appear in the cited passages puts a visible warning on the answer;
- if search finds nothing relevant, the model isn't called at all.

This costs some "helpfulness". Users will get "not found" or an amber warning where a looser assistant would
have produced a confident paragraph. But our users told us a wrong answer is worse than no answer, and the
most damaging wrong answer in contracts and reports is a wrong number. A prompt that says "don't make things
up" is a request. A check in code is a guarantee, and it's free, instant, testable and explainable to the
user. Everything else (better retrieval, rerankers, bigger models) improves how often we're right. This
decision limits how badly we can be wrong.
