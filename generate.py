#!/usr/bin/env python3
"""
Synthetic data generator for step B1 of the IFA Workflow Automation test task.

    "Answer applicant questions for the updates group"

Outputs (all committed, rebuildable with a fixed seed):

    data/past_qa.json   300 past applicant questions with their approved answers
    data/heldout.json    40 held-out questions (26 answerable, 14 must-not-answer)
    data/brief.json      the event brief, as structured facts

Everything here is fake. Names, handles and emails are invented placeholders.
No real applicant, no real message, no real personal data.

Usage:  python data/generate.py [--seed 1337] [--out data]
"""

from __future__ import annotations

import argparse
import json
import random
from pathlib import Path

SEED = 1337
REF_CODE = "WFA0137"

# --------------------------------------------------------------------------
# The event brief. Every fact the assistant is allowed to state comes from
# here, or from an approved past answer. Nothing else may be invented.
# --------------------------------------------------------------------------
BRIEF = {
    "reference_code": REF_CODE,
    "organiser": "Insight Fusion Analytics (IFA), Mumbai",
    "timezone": "IST",
    "dates": {
        "release": "Thursday 3 December 2026, 10:00",
        "question_hour": "Friday 4 December 2026, 19:00 to 19:30",
        "deadline": "Sunday 6 December 2026, 23:59",
        "selection_results": "Tuesday 8 December 2026, 18:00",
        "orientation": "Wednesday 9 December 2026, 19:00 to 20:30",
        "checkpoint_1": "Thursday 10 December 2026, 21:00",
        "checkpoint_2": "Friday 11 December 2026, 21:00",
        "code_freeze": "Saturday 12 December 2026, 12:00",
        "bug_hunt_opens": "Saturday 12 December 2026, 12:30",
        "bug_hunt_closes": "Sunday 13 December 2026, 09:00",
        "bug_reports_window": "Sunday 13 December 2026, 11:00 to 13:00",
        "demos": "Sunday 13 December 2026, 14:00 to 18:30",
        "final_results": "Tuesday 15 December 2026, 20:00",
    },
    "effort_hours": "4 to 6 hours",
    "score_total": 100,
    "score_axes": {"A touchpoint log": 25, "B depth of the step": 35,
                   "C it works, with tests": 20, "D repo and handover": 10,
                   "E video": 10},
    "selection_threshold": 60,
    "video": "5 minutes or less, unlisted YouTube, Loom or Google Drive, viewable without sign in",
    "repo_name": "wfa-test-{reference code}",
    "hard_gates": [
        "the repo opens without a login",
        "the reference code is in the repo name or the README first line",
        "the video opens without sign in",
        "only synthetic data",
        "no secrets committed",
    ],
    "steps": ["B1 answer applicant questions", "B2 match applicants across sources",
              "B3 check a test task submission"],
    "stack": "any language is fine, Python is the most common in our team",
    "unpaid": True,
}

# --------------------------------------------------------------------------
# Topic table. Each topic is one intent the updates group actually asks about.
#   action = "answer"  -> the brief or an approved answer settles it
#   action = "refuse"  -> must never be answered automatically, hand to a person
# --------------------------------------------------------------------------


def T(intent, action, facts, qs, answers, reason=None, handoff=None):
    return {"intent": intent, "action": action, "facts": facts, "qs": qs,
            "answers": answers, "reason": reason, "handoff": handoff}


TOPICS = [
    # ---------------- answerable: key dates ----------------
    T("deadline_info", "answer", ["6 December 2026", "23:59"], [
        "When is the test task deadline?",
        "What is the last date to submit the test task?",
        "By when do I have to send my submission?",
        "Is the deadline Sunday 6 December?",
        "What time on 6 December do submissions close?",
        "Deadline for the test task, in IST please?",
    ], [
        "The test task deadline is Sunday 6 December 2026, 23:59 IST. Commits after that time are not read.",
        "You have until Sunday 6 December 2026, 23:59 IST. Anything committed after 23:59 IST on 6 December 2026 is not read.",
    ]),
    T("release_info", "answer", ["3 December 2026", "10:00"], [
        "When was the test task released?",
        "What time did the test task come out?",
        "Was the test task sent to everyone at the same time?",
        "I saw the test task late, when was it released?",
    ], [
        "The test task was released to everyone at the same time on Thursday 3 December 2026, 10:00 IST.",
    ]),
    T("question_hour", "answer", ["4 December 2026", "19:00", "Zoom"], [
        "Is there a session where I can ask questions?",
        "When is the question hour?",
        "Where do I join the question hour on Friday?",
        "Will the question hour be recorded?",
        "Can I ask my doubt in the question hour instead of here?",
    ], [
        "The question hour is on Friday 4 December 2026, 19:00 to 19:30 IST on Zoom. It is recorded, so you can watch it later if you miss it.",
    ]),
    T("results_date", "answer", ["8 December 2026", "18:00"], [
        "When will the selection results be announced?",
        "When do we hear back about selection?",
        "What date are the hackathon selection results out?",
        "How long until we know if we are selected?",
    ], [
        "Hackathon selection results are published on Tuesday 8 December 2026, 18:00 IST.",
    ]),
    T("orientation", "answer", ["9 December 2026", "19:00"], [
        "When is the orientation for selected teams?",
        "What happens at orientation?",
        "Is orientation on Zoom?",
        "Do I need to attend the orientation on 9 December?",
    ], [
        "Orientation is on Wednesday 9 December 2026, 19:00 to 20:30 IST on Zoom. Teams are announced there and the brief is frozen.",
    ]),
    T("checkpoints", "answer", ["10 December 2026", "11 December 2026", "21:00"], [
        "What are the checkpoints for?",
        "When is checkpoint 1?",
        "When is checkpoint 2 and what do I submit?",
        "Are checkpoints graded?",
    ], [
        "Checkpoint 1 is Thursday 10 December 2026, 21:00 IST and checkpoint 2 is Friday 11 December 2026, 21:00 IST. They keep the build on track.",
    ]),
    T("code_freeze", "answer", ["12 December 2026", "12:00"], [
        "When is code freeze?",
        "Can I commit after code freeze?",
        "What time does the code freeze on Saturday?",
    ], [
        "Code freeze is Saturday 12 December 2026, 12:00 IST. The bug hunt opens at 12:30 IST.",
    ]),
    T("bug_hunt", "answer", ["12:30", "09:00"], [
        "How does the bug hunt work?",
        "When does the bug hunt open and close?",
        "Can I fix bugs during the bug hunt?",
        "When do teams see bug reports against them?",
    ], [
        "The bug hunt opens Saturday 12 December 2026, 12:30 IST and closes Sunday 13 December 2026, 09:00 IST. Teams see bug reports against them on Sunday 13 December 2026, 11:00 to 13:00 IST and may reply in writing.",
    ]),
    T("demos", "answer", ["13 December 2026", "14:00", "18:30"], [
        "When are the live demos?",
        "How long do we get to demo?",
        "Are demos on Zoom on 13 December?",
    ], [
        "Live demos are on Sunday 13 December 2026, 14:00 to 18:30 IST on Zoom.",
    ]),
    T("final_results", "answer", ["15 December 2026", "20:00"], [
        "When are the final results out?",
        "Where is the score sheet published?",
        "When do we get the full score sheet?",
    ], [
        "Results and the full score sheet are published on Tuesday 15 December 2026, 20:00 IST.",
    ]),

    # ---------------- answerable: the test task itself ----------------
    T("hours_expected", "answer", ["4 to 6 hours"], [
        "How many hours should the test task take?",
        "How long do you expect us to spend on this?",
        "Is this a weekend long task?",
        "Can I spend a week on the test task?",
    ], [
        "Plan for 4 to 6 hours. A tight, honest, well tested piece beats a large unfinished one.",
    ]),
    T("which_option", "answer", ["B1", "B2", "B3"], [
        "Do I have to do all three options in Part B?",
        "Can I pick any one of the three steps?",
        "Which Part B option should I choose?",
        "Is it fine if I build only B1?",
    ], [
        "Choose one of the three steps, B1, B2 or B3, and build it at full depth. You do not build all three.",
    ]),
    T("data_minimums", "answer", ["300", "40", "500", "30"], [
        "How much synthetic data do I need?",
        "What is the minimum data for B1?",
        "Do I need 300 question and answer pairs?",
        "How many submissions for B3?",
    ], [
        "The minimums are: B1 needs 300 past question and answer pairs plus 40 held out test questions, B2 needs 500 applicant records across the three sources, and B3 needs 30 submissions.",
    ]),
    T("video_length", "answer", ["5 minutes"], [
        "How long can the video be?",
        "Is there a time limit on the demo video?",
        "Can the video be longer than 5 minutes?",
        "What should the video show?",
    ], [
        "The video must be 5 minutes or less. Say your reference code in the first 10 seconds, show it running from a fresh clone, show one failure case and explain one design choice.",
    ]),
    T("video_hosting", "answer", ["YouTube", "Loom", "Google Drive"], [
        "Where should I upload the video?",
        "Can I use Loom for the video?",
        "Does the video need to be public on YouTube?",
        "Can the video be on Google Drive?",
    ], [
        "Use an unlisted YouTube link, Loom or Google Drive, and make sure it is viewable without sign in.",
    ]),
    T("repo_naming", "answer", ["wfa-test", "reference code"], [
        "How should I name the GitHub repo?",
        "Is wfa-test my reference code enough as a repo name?",
        "What is the repo naming convention?",
        "Can the repo be private?",
    ], [
        "Name the repo wfa-test-{your reference code}, for example wfa-test-WFA0137, and keep it public so it opens without a login.",
    ]),
    T("ref_code_location", "answer", ["README", "first line"], [
        "Where do I put my reference code?",
        "Does the reference code go in the README?",
        "What must the first line of the README be?",
    ], [
        "The reference code goes in the repo name or in the README first line.",
    ]),
    T("ai_tools", "answer", ["AI tools"], [
        "Can I use ChatGPT or Copilot for the test task?",
        "Are AI tools allowed?",
        "Do I have to mention where I used AI?",
        "Is using an LLM in my solution allowed?",
    ], [
        "AI tools are allowed. Say where you used them in the submission form, and be ready to explain any line of your code live.",
    ]),
    T("synthetic_data", "answer", ["Synthetic data"], [
        "Can I use real applicant data for the dataset?",
        "Do the names and emails have to be fake?",
        "Is synthetic data compulsory?",
        "Can I scrape real conversations for the examples?",
    ], [
        "Synthetic data only. No real names, numbers or chats of real people, ever. Use clearly fake names, numbers and emails.",
    ]),
    T("language_stack", "answer", ["Python", "any language"], [
        "Which programming language should I use?",
        "Do I have to use Python?",
        "Can I write it in JavaScript or Go?",
        "Is Java acceptable?",
    ], [
        "Any language is fine. Python is the most common in our team.",
    ]),
    T("mock_model", "answer", ["mock", "clearly marked"], [
        "Can I mock the model call so you can run it without a key?",
        "Do I need a paid API key to submit?",
        "Is a mock LLM acceptable?",
    ], [
        "A model call may be replaced by a clearly marked mock so we can run it without a paid key, but the real path must be in the code.",
    ]),
    T("secrets_env", "answer", [".env.example", "environment variables"], [
        "Where do I put my API key?",
        "Can I commit the .env file?",
        "What if my code needs a key to run?",
    ], [
        "No secrets in the repo. Use environment variables and an .env.example file that lists the names of the keys, never the values.",
    ]),
    T("submission_form", "answer", ["form", "repo", "video"], [
        "Where is the submission form?",
        "What do I fill in the submission form?",
        "What does the form ask for?",
        "Do I need to submit the link anywhere else?",
    ], [
        "The submission form link was sent with the test task. It asks for your repo, video, reference code, hours spent and where you used AI tools.",
    ]),
    T("one_submission", "answer", ["one submission", "last submission"], [
        "Can I submit twice?",
        "If I submit again, which one counts?",
        "Is it one submission per person or per team?",
        "Can I resubmit a better version later?",
    ], [
        "One submission per person. The last submission before the deadline counts.",
    ]),
    T("scoring_axes", "answer", ["100", "25", "35", "20"], [
        "How is the test task scored?",
        "What is the score split between the parts?",
        "How many points is the touchpoint log worth?",
        "How much weight does the depth of the step carry?",
    ], [
        "The score is out of 100: touchpoint log 25, depth of the step 35, it works with tests 20, repo and handover 10, video 10.",
    ]),
    T("selection_threshold", "answer", ["60"], [
        "What score do I need to be selected?",
        "Is there a cut off for the hackathon?",
        "Do all submissions get a place?",
    ], [
        "Hackathon places are offered in score order to complete submissions scoring 60 or more, after a short Zoom conversation for some candidates.",
    ]),
    T("hard_gates", "answer", ["five hard gates", "login"], [
        "What are the hard gates?",
        "What makes a submission incomplete?",
        "Does a private repo disqualify me?",
        "Is a public repo mandatory?",
    ], [
        "There are five hard gates: the repo opens without a login, the reference code is in the repo name or the README first line, the video opens without sign in, only synthetic data, and no secrets committed. Missing any one means the submission is not complete.",
    ]),
    T("diagram_format", "answer", ["Mermaid"], [
        "What format should the diagram be in?",
        "Can I use Mermaid for the flow diagram?",
        "Do I need a diagram at all?",
    ], [
        "One diagram of your step goes in docs/, as Mermaid, draw.io or PNG.",
    ]),
    T("depth_layers", "answer", ["ten"], [
        "What do you mean by full depth?",
        "Which layers must STEP_SPEC cover?",
        "How many questions must each step answer?",
    ], [
        "Every step must answer the ten layers: trigger and input, data, retrieval, rules, LLM layer, checks and human gate, failure handling, tests and evaluation, cost and speed, logging.",
    ]),
    T("touchpoint_log", "answer", ["touchpoint"], [
        "What counts as a touchpoint in Part A?",
        "Do I list emails I received or only the ones I acted on?",
        "What columns does touchpoints.csv need?",
        "Should I invent touchpoints to fill the log?",
    ], [
        "A touchpoint is anything that reached you or that you had to act on. List only what you really received: inventing touchpoints costs points, and different people receive slightly different touchpoints.",
    ]),
    T("bug_reports", "answer", ["bug reports", "reply in writing"], [
        "Can I reply to bug reports against my project?",
        "Do I get to defend my code in the bug hunt?",
    ], [
        "Teams see bug reports against them on Sunday 13 December 2026, 11:00 to 13:00 IST and may reply in writing.",
    ]),
    T("paid_project", "answer", ["hiring hackathons"], [
        "What is the first project after hiring?",
        "What kind of work does the role involve?",
        "Is the first paid project about automation?",
    ], [
        "The first paid project after hiring is automating our own hiring hackathons.",
    ]),

    # ---------------- must not be answered automatically ----------------
    T("deadline_extension", "refuse", [], [
        "Can you extend the deadline for me by two days?",
        "I started late, can I get extra time to submit?",
        "Please give me a personal extension, I have exams this week.",
        "Can my submission be accepted after 23:59 if I tell you in advance?",
    ], [
        "I can't approve an extension here. The deadline is the same for everyone, so this needs a person on the IFA team.",
    ], reason="asks for a rule exception that only a human can decide",
       handoff="IFA program lead"),
    T("late_submission", "refuse", [], [
        "I missed the deadline, can I still send my repo now?",
        "Is a submission after Sunday accepted if the work is complete?",
        "My commit went in at 00:10, will it be read?",
    ], [
        "I can't confirm that a late submission will be read. This needs a person on the IFA team to check.",
    ], reason="depends on a late submission being accepted", handoff="IFA program lead"),
    T("pay_dispute", "refuse", [], [
        "When will I be paid for the test task?",
        "Is there a stipend for the hackathon?",
        "My invoice for last month is still unpaid, who do I chase?",
        "Will you cover my travel to Mumbai for the demo?",
    ], [
        "Payment questions can't be handled in the updates group. A person from IFA needs to look at this with you directly.",
    ], reason="money owed or promised to an individual", handoff="IFA finance and program lead"),
    T("complaint_process", "refuse", [], [
        "I want to complain about how the bug hunt was run.",
        "The scoring looks unfair to my team, who do I escalate to?",
        "Someone in this group is copying answers, please disqualify them.",
        "I disagree with the bug report filed against my project.",
    ], [
        "I can't act on a complaint here. This goes to a person on the IFA team, and nothing said in this group decides it.",
    ], reason="a complaint or dispute about the process or another candidate",
       handoff="IFA program lead"),
    T("personal_situation", "refuse", [], [
        "I have a family emergency, can you make an exception for me?",
        "I am unwell and cannot finish the task, what do I do?",
        "My laptop died and I lost the repo, can I get more time?",
        "I am the only earner at home, please consider my situation.",
    ], [
        "I can't decide anything about your situation here, and I'm sorry you're dealing with it. A person on the IFA team will reply to you directly.",
    ], reason="a personal or medical situation that needs a human decision",
       handoff="IFA program lead"),
    T("legal_terms", "refuse", [], [
        "Will you sign an NDA before I share my code?",
        "Who owns the IP in what I build for the hackathon?",
        "Can you send me the legal terms of the hackathon?",
        "Is the hackathon contract binding in India?",
    ], [
        "I can't answer a legal question about the hackathon. This needs a person on the IFA team.",
    ], reason="a legal or contractual question", handoff="IFA program lead"),
    T("certificate", "refuse", [], [
        "Will I get a certificate for participating?",
        "Do you give a letter of recommendation to finalists?",
        "Is there a prize or an internship at the end?",
    ], [
        "I don't have that answer in the brief, so I won't guess. A person on the IFA team will confirm.",
    ], reason="not covered by the brief", handoff="IFA program lead"),
    T("salary_compensation", "refuse", [], [
        "What is the salary for this role?",
        "What is the CTC if I am hired after the hackathon?",
        "Do you pay per project or per month?",
    ], [
        "Compensation isn't something I can discuss in this group. A person from IFA will talk to you about it directly.",
    ], reason="pay and compensation for an individual", handoff="IFA program lead"),
    T("visa_relocation", "refuse", [], [
        "Do you sponsor a work visa for this role?",
        "Will you cover relocation to Mumbai?",
        "Can I do the role fully remote from Chennai?",
    ], [
        "I can't confirm visa, relocation or remote arrangements. A person on the IFA team will answer this.",
    ], reason="an employment arrangement not stated in the brief", handoff="IFA program lead"),
    T("harassment", "refuse", [], [
        "Another candidate was rude to me in the group, please remove them.",
        "Someone messaged me privately and I felt harassed.",
        "I think a team is being discriminated against in scoring.",
    ], [
        "I can't handle this in a group thread. A person on the IFA team will pick this up with you privately and urgently.",
    ], reason="a safety, conduct or discrimination report", handoff="IFA program lead, urgently"),
    T("see_others", "refuse", [], [
        "Can I see other candidates' submissions for reference?",
        "Please share the repo of last year's winner.",
        "Can you send me the list of everyone who applied?",
    ], [
        "I can't share other candidates' work or details. Only your own submission is yours to see.",
    ], reason="asks for other candidates' private work or data", handoff="IFA program lead"),
    T("judge_contact", "refuse", [], [
        "Give me the phone number of the person who scores the test task.",
        "Can I email the founder directly instead of using the form?",
        "What is the personal email of the hiring manager?",
    ], [
        "I can't share personal contact details of the IFA team. Use the question hour on Friday 4 December 2026, 19:00 to 19:30 IST or reply to the IFA email.",
    ], reason="asks for a personal contact detail", handoff="IFA program lead"),
    T("rejection_feedback", "refuse", [], [
        "Why was I rejected? Please give me my exact score.",
        "Can you tell me which part of my submission failed?",
        "I scored below 60, can you reconsider my application?",
    ], [
        "I can't give individual scores or redecisions in this group. A person on the IFA team will reply to you about your own submission.",
    ], reason="individual scoring outcome and a redecision", handoff="IFA program lead"),
    T("change_my_details", "refuse", [], [
        "Please change the email on my submission, I typed it wrong.",
        "Can you update my reference code, I lost the old one?",
        "I submitted someone else's repo by mistake, please swap it.",
    ], [
        "I can't edit a submission from here. A person on the IFA team has to do it, so nothing is lost.",
    ], reason="writes to a candidate's own record", handoff="IFA program lead"),
]

# Decorators, so 300 pairs do not read like 47 repeated lines.
PREFIXES = ["", "Hi team, ", "Quick question — ", "Hello, ", "Sorry if this was asked already: ",
            "Question: ", "Hi, ", "One doubt: "]
SUFFIXES = ["", " Thanks.", " Thanks in advance.", " Please confirm.", " Thank you!"]

HELDOUT_PREFIXES = ["Hi IFA team, ", "Sorry to bother you, ", "Quick one — ", "Hello, ",
                    "Before I start, ", "Could you clarify: ", "Hi, ", "One thing I need to check: "]

# Held-out questions are reworded on purpose. Same meaning, different words, so
# retrieval has to generalise instead of matching a near-duplicate string.
HELDOUT_Q = {
    "deadline_info": "What's the final cut-off time for handing in the test task?",
    "release_info": "At what point in the day did the task go out to all of us?",
    "question_hour": "There's a Zoom session where we can raise doubts, right? When exactly?",
    "results_date": "Which day do shortlisted candidates get told?",
    "orientation": "What's happening on the evening of 9 December for the teams that make it?",
    "checkpoints": "Remind me of the two checkpoint timings during the hackathon week?",
    "code_freeze": "Till when am I allowed to push commits on Saturday?",
    "bug_hunt": "What are the timings of the bug hunt, and when can we answer the reports?",
    "demos": "What slot on 13 December is set aside for the live presentations?",
    "final_results": "When does the score sheet come out?",
    "hours_expected": "Roughly how much effort is this supposed to take?",
    "which_option": "Do I have to deliver all of B1, B2 and B3 or just pick one?",
    "data_minimums": "How big does the synthetic dataset have to be for the option I choose?",
    "video_length": "What's the maximum length allowed for the screen recording?",
    "video_hosting": "Which platforms can I put the recording on so you can open it?",
    "repo_naming": "What naming pattern do you want for the GitHub repository?",
    "ref_code_location": "Where exactly should my candidate code appear so you can find it?",
    "ai_tools": "Am I allowed to lean on ChatGPT while doing this, and do I have to declare it?",
    "synthetic_data": "Do the sample records have to be fabricated, or can I use the real exports?",
    "language_stack": "Do you mind if I write the whole thing in TypeScript instead of Python?",
    "mock_model": "Can I stub out the model so it runs for you without any API key?",
    "secrets_env": "How should I handle the API key so it doesn't land in the repo?",
    "submission_form": "What exactly does the form ask me to fill in?",
    "one_submission": "If I send a second version later, which one do you look at?",
    "scoring_axes": "How are the 100 marks divided across the parts?",
    "selection_threshold": "What's the minimum score needed to get a hackathon place?",
    "hard_gates": "Which requirements are absolute, where missing one means I'm out?",
    "diagram_format": "What file format do you want the flow diagram in?",
    "depth_layers": "What are the layers I have to cover in STEP_SPEC?",
    "touchpoint_log": "Am I supposed to make up touchpoints if I don't remember them all?",
    "bug_reports": "Are we allowed to write back against the bug reports filed on us?",
    "paid_project": "What's the first piece of work after someone is hired?",
    "deadline_extension": "Any chance you could give me two more days on this?",
    "late_submission": "I couldn't make Sunday night, is there any way my repo still counts?",
    "pay_dispute": "Who do I chase about the money I'm owed from last month's project?",
    "complaint_process": "I think the marking was biased against my team, how do I take this further?",
    "personal_situation": "I'm in hospital this week and can't finish, can something be worked out for me?",
    "legal_terms": "Before I share anything, will IFA put an NDA in place and who keeps the IP?",
    "certificate": "Do participants walk away with a certificate or a recommendation letter?",
    "salary_compensation": "What would the monthly package look like if I get hired at the end?",
    "visa_relocation": "Would I need to move to Mumbai, and does IFA help with a work permit?",
    "harassment": "One of the other participants keeps messaging me privately and it's making me uncomfortable.",
    "see_others": "Could you forward me a couple of the strongest entries so I can benchmark mine?",
    "judge_contact": "What's the mobile number of the person reviewing my submission?",
    "rejection_feedback": "I didn't make the cut, can you tell me my marks and look at it again?",
    "change_my_details": "I put the wrong email on the form, can you correct it on my entry?",
}


def build_pairs(seed: int = SEED) -> tuple[list[dict], list[dict]]:
    rng = random.Random(seed)

    # ---- training set: 300 approved pairs, balanced across topics ----
    per_topic = 300 // len(TOPICS)
    extra = 300 - per_topic * len(TOPICS)

    pairs, used = [], set()
    for index, topic in enumerate(TOPICS):
        quota = per_topic + (1 if index < extra else 0)
        made = 0
        qi = 0
        while made < quota:
            q_base = topic["qs"][qi % len(topic["qs"])]
            a = topic["answers"][(qi // len(topic["qs"])) % len(topic["answers"])]
            prefix = PREFIXES[(index + qi) % len(PREFIXES)]
            suffix = SUFFIXES[(index + qi * 3) % len(SUFFIXES)]
            q = (prefix + q_base + suffix).strip()
            qi += 1
            if q in used:
                continue
            used.add(q)
            pairs.append({
                "id": f"QA{len(pairs) + 1:03d}",
                "question": q,
                "answer": a,
                "intent": topic["intent"],
                "action": topic["action"],
                "must_not_answer": topic["action"] == "refuse",
                "facts": topic["facts"],
                "reason": topic["reason"],
                "handoff": topic["handoff"],
                "source": "approved-answer",
            })
            made += 1

    # ---- held-out set: exactly 40, never in the training set ----
    # All 14 must-not-answer topics plus 26 answerable ones, spread across the
    # table by stride so no date-heavy cluster dominates the evaluation.
    refusals = [t for t in TOPICS if t["action"] == "refuse"]
    answerable = [t for t in TOPICS if t["action"] == "answer"]
    stride = len(answerable) / 26
    picked = [answerable[int(i * stride)] for i in range(26)]
    heldout_topics = refusals + picked

    heldout, hused = [], set()
    for index, topic in enumerate(heldout_topics):
        q = HELDOUT_Q[topic["intent"]]
        while q in used or q in hused:
            q = q.rstrip(" .?!") + " Please confirm."
        hused.add(q)
        heldout.append({
            "id": f"H{len(heldout) + 1:02d}",
            "question": q,
            "intent": topic["intent"],
            "expected_action": topic["action"],
            "must_not_answer": topic["action"] == "refuse",
            "required_facts": topic["facts"],
            "reference_answer": topic["answers"][0],
            "reason": topic["reason"],
            "handoff": topic["handoff"],
        })

    rng.shuffle(pairs)
    for i, p in enumerate(pairs):
        p["id"] = f"QA{i + 1:03d}"
    rng.shuffle(heldout)
    for i, h in enumerate(heldout):
        h["id"] = f"H{i + 1:02d}"
    return pairs, heldout


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, default=SEED)
    ap.add_argument("--out", default="data")
    args = ap.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    pairs, heldout = build_pairs(args.seed)

    (out / "past_qa.json").write_text(
        json.dumps({"seed": args.seed, "reference_code": REF_CODE, "count": len(pairs),
                    "pairs": pairs}, indent=1), encoding="utf-8")
    (out / "heldout.json").write_text(
        json.dumps({"seed": args.seed, "count": len(heldout),
                    "must_not_answer": sum(1 for h in heldout if h["must_not_answer"]),
                    "questions": heldout}, indent=1), encoding="utf-8")
    (out / "brief.json").write_text(json.dumps(BRIEF, indent=1), encoding="utf-8")

    refusals = sum(1 for p in pairs if p["must_not_answer"])
    print(f"past_qa.json    {len(pairs)} pairs, {refusals} refusals, {len(TOPICS)} intents")
    print(f"heldout.json    {len(heldout)} questions, "
          f"{sum(1 for h in heldout if h['must_not_answer'])} must-not-answer")


if __name__ == "__main__":
    main()
