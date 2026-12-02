# Supported typing recovery in the Korean card ladder

**Status** — Proposed for a single-enrollment pilot

## Why change the ladder

A review of daily practice showed stronger recognition than independent typing, especially when the prompt supplied only an English cue. The existing daily goal remained achievable even when typing made up most of the review. Because the tasks covered different words, the comparison identifies where to add support without isolating vocabulary retrieval, spelling, or keyboard fluency.

Today a graded typing miss reveals the answer, clears the typing sign-off, and schedules a recognition recheck. A recognition pass can return the word to typing the following study day. Guided practice is available through the tricky-word drill, which normally serves one word per day after two graded misses. The proposed change gives a typing miss a direct path to supported spelling practice.

## Approach

Borrow the weekly dictation sequence of copying and then typing from audio, and use it inside the daily ladder for a few missed words. Reuse the existing answer reveal, copy input, and audio typing interaction. Immediate correction on every miss would interrupt a review and could add dozens of steps. Raising the tricky-drill quota would add longer drills and still require repeated misses before offering support. A short, bounded follow-up can start after the first miss and fit inside the existing daily time budget.

Pilot this for one Korean vocabulary enrollment. Keep recognition scheduling, the new-card allowance, and the weekly 받아쓰기 workflow as they are. The teacher view should distinguish recognition from independent typing sign-off. This pilot addresses daily graded typing rechecks, including both incorrect submissions and “Don’t know.”

## Learner experience

1. On a typing miss, show the existing answer panel and Korean audio. **Next** advances normally. Record one graded miss and queue the word for supported practice.
2. After due rechecks and before new-word rounds, offer supported practice for **up to three distinct words per study day**, oldest queued first. Break same-day ties by the order of the first miss. The limit applies across sittings, with an interrupted word counting once. Use the existing daily time budget and defer unfinished work when the budget runs out.
3. For each word, show and play the Korean and offer one copy attempt. After a correct copy, hide the text and play the audio for one unassisted typing attempt. A wrong answer or “Don’t know” reveals the word and advances. A skipped or incorrect copy reveals the word and ends that word’s practice for the day. Either route leaves an audio follow-up due.
4. On the next study day, give the word its due recognition check. After a recognition pass, give it one **independent audio-only typing follow-up** that day, ahead of new-word rounds and ahead of new supported practice. If recognition fails, return the word to Familiar and use the existing recognition path to regain eligibility for the audio check. If time runs out after the recognition pass, carry the audio follow-up to the next study day with that pass recorded.
5. An independent audio pass restores the existing typing sign-off and makes English-cue typing eligible at a later scheduled review. An audio miss keeps English-cue typing ineligible and requeues supported practice. If the word already received supported practice that day, it becomes eligible for another practice turn on the next study day.

The audio retry within supported practice is ungraded even when the answer is correct. An independent audio follow-up needs to occur on a later study day than the supported attempt. For new sign-offs during the pilot, the first eligible graded typing task uses audio. Existing sign-offs remain valid until the normal lapse rule clears them. For words without playable Korean audio, allow recognition review and defer audio-based practice and sign-off until audio is available.

## Scheduling and stored progress

Store recovery progress per learner, package, and stable word ID. Persist when the word entered the queue, whether it is awaiting supported practice or an independent follow-up, the last study day of supported practice, and whether the follow-up recognition check has passed. Keep that state across reloads and enforce the study-day cap with existing day and sitting records. Apply each response through the current idempotent response path so a retry cannot add another miss, consume a slot twice, or advance the word twice.

Reuse the existing graded lapse and recognition rules. While a recovery word awaits support or an independent follow-up, suppress its ordinary English-cue typing prompt. Serve each word at most one graded typing prompt per study day. Excluded or removed cards leave recovery eligibility. If the normal tricky drill selects a recovery word, give priority to the shorter recovery practice and avoid serving both forms of guided practice for that word on the same day. An empty queue takes the learner through the usual flow. Existing learner records can start with an empty queue.

## How we judge the pilot

Use the first **10 completed study days** to check whether the queue stays manageable and whether the learner can retrieve the same words a study day later. Record the originating task and result, the supported copy and audio outcomes, and the first independent audio outcome with the elapsed study days. Report the number of eligible words that reached a follow-up, the pass rate among those attempted, and how many follow-ups were deferred. Show “Don’t know” separately from a submitted miss. Compare next-day audio performance for the same words where the logs have a comparable prior audio attempt. Track daily completion, session time, and English-cue performance after an audio pass. Treat small counts as descriptive.

The three-word limit and 10-day observation window are proposed pilot defaults. Review them once we can see whether the supported practice fits and whether words are returning successfully from the queue.

## Acceptance scenarios

- “Don’t know” on a graded English-cue or audio typing recheck reveals the answer, writes one graded miss, and queues the word once. A recognition miss still follows the regular Familiar path.
- Four eligible words with time remaining produce at most three supported practice slots. Reopening the session resumes the active slot, and the fourth word can be served on a later study day.
- Copy and same-day audio practice produce feedback and leave typing sign-off unset. The next study day tests recognition and then independent audio. A pass restores typing sign-off. A miss returns the word to practice.
- A missing audio file, an excluded card, or an expired time budget leaves a usable path through the lesson. Resuming after a timeout does not repeat a graded submission.
- Week W49 dictation still follows its own match, copy, and blind rules, including its separate progress record.
