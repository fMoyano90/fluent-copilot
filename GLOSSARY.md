# Fluent Copilot

Core domain vocabulary for Fluent Copilot, a desktop communication copilot and English practice companion.

## Language

### Live Meeting Assistance

**Live Session**:
An in-memory session that transcribes, optionally translates, and suggests replies during a live or authorized practice conversation.
_Avoid_: Call, meeting room, recording

**Session Context**:
A temporary, editable, in-memory note describing the current meeting's goal or background, sent only with reply suggestions.
_Avoid_: Meeting notes, system prompt, persistent context

### English Coach

**Practice Session**:
An in-memory English Coach roleplay session bound to a Scenario and Assistance Level, discarded on reset or exit.
_Avoid_: Lesson, class, practice log

**Scenario**:
A curated technical or commercial roleplay setting, optionally narrowed by temporary practice context and the user's opt-in profile.
_Avoid_: Script, template, prompt

**Attempt**:
A single user response to a Coach turn during a Practice Session, provided either through an explicit microphone voice turn or typed text.
_Avoid_: Submission, recording, answer

**Assistance Level**:
The degree of pre-Attempt scaffolding active for a Coach turn: *Full suggestion*, *Keywords*, *On-demand help*, or *Independent*.
_Avoid_: Difficulty, tier, mode

**Turn Hint**:
Optional pre-Attempt scaffolding (keywords or a full suggested phrasing) paired with a Coach turn according to the active Assistance Level.
_Avoid_: Cheat, clue, answer key

**Turn Feedback**:
Brief post-Attempt coaching notes on clarity, phrasing, and vocabulary without validated proficiency or pronunciation scores.
_Avoid_: Grade, score, evaluation

**Session Summary**:
An end-of-Practice-Session synthesis highlighting strengths and concrete phrasing or communication patterns to reinforce.
_Avoid_: Report card, assessment
