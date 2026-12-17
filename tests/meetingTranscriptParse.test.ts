import { describe, expect, it } from 'vitest';
import { parseMeetingTranscript, parsePlainTranscript, parseVtt } from '../src/services/meetingPipeline/meetingTranscriptParse';

const TEAMS_VTT = `﻿WEBVTT

0f2c8b1e-7d3a-4f8e-9a1b-2c3d4e5f6a7b/12-0
00:00:03.120 --> 00:00:05.480
<v Louis Strydom>Morning everyone, let's start.</v>

0f2c8b1e-7d3a-4f8e-9a1b-2c3d4e5f6a7b/12-1
00:00:05.600 --> 00:00:08.000
<v Louis Strydom>First item is the Q3 budget.</v>

0f2c8b1e-7d3a-4f8e-9a1b-2c3d4e5f6a7b/18-0
00:00:09.000 --> 00:00:14.250
<v Kenneth O'Brien>I'll send the revised numbers
by Friday &amp; loop in finance.

00:01:02.000 --> 00:01:04.000
<v.loud Anna-Maria Löw>Agreed.</v>
`;

const ZOOM_VTT = `WEBVTT

1
00:00:01.234 --> 00:00:04.567
Louis Strydom: Hello, can everyone hear me?

2
00:00:05.000 --> 00:00:09.100
Kenneth: Yes. Note: the deck is in the channel.

3
00:00:10.000 --> 00:00:12.000
Kenneth: I'll take the action to update it.
`;

const TEAMS_DOCX_TEXT = `Weekly sync-20241210_100000-Meeting Recording
December 10, 2024, 10:00AM
45m 12s

Louis Strydom started transcription

Louis Strydom   0:03
Morning everyone.
First the budget.

Kenneth O'Brien\t1:02
I'll send the revised numbers by Friday.

Louis Strydom   1:05:09
Thanks all.

Louis Strydom stopped transcription
`;

const MEET_TEXT = `Project kickoff - Transcript
Attendees
Louis Strydom, Kenneth O'Brien
Transcript
00:00:00
Louis Strydom: Welcome to the kickoff.
Kenneth O'Brien: Thanks. I will draft the plan
and share it tomorrow.
00:05:00
Louis Strydom: Great, let's close.
`;

describe('parseVtt', () => {
    it('reads Teams voice tags as real speaker names and merges consecutive cues', () => {
        const r = parseVtt(TEAMS_VTT);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.platform).toBe('teams');
        expect(r.value.lines).toEqual([
            { at: 3, speaker: 'Louis Strydom', text: "Morning everyone, let's start. First item is the Q3 budget." },
            { at: 9, speaker: "Kenneth O'Brien", text: "I'll send the revised numbers by Friday & loop in finance." },
            { at: 62, speaker: 'Anna-Maria Löw', text: 'Agreed.' },
        ]);
    });

    it('two voices in one cue are two lines', () => {
        const r = parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<v Alice>Hi</v>\n<v Bob>Hello</v>\n');
        expect(r.ok && r.value.lines).toEqual([{ at: 1, speaker: 'Alice', text: 'Hi' }, { at: 1, speaker: 'Bob', text: 'Hello' }]);
    });

    it('reads Zoom name prefixes, keeping a later colon in the text', () => {
        const r = parseMeetingTranscript(ZOOM_VTT, 'vtt');
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.platform).toBe('zoom');
        expect(r.value.lines).toEqual([
            { at: 1, speaker: 'Louis Strydom', text: 'Hello, can everyone hear me?' },
            { at: 5, speaker: 'Kenneth', text: "Yes. Note: the deck is in the channel. I'll take the action to update it." },
        ]);
    });

    it('does not take an odd prefix in an unlabelled file as a speaker', () => {
        const r = parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello there.\n\n00:00:03.000 --> 00:00:04.000\nNote: this is a note.\n\n00:00:05.000 --> 00:00:06.000\nAnd more.\n');
        expect(r.ok && r.value.lines).toEqual([{ at: 1, text: 'Hello there.' }, { at: 3, text: 'Note: this is a note.' }, { at: 5, text: 'And more.' }]);
    });

    it('refuses a file without the header, a broken cue, an empty one, and active markup', () => {
        expect(parseVtt('00:00:01.000 --> 00:00:02.000\nhi')).toEqual({ ok: false, error: 'meeting-transcript-unreadable' });
        expect(parseVtt('WEBVTT\n\nnot a timing\nhi\n')).toEqual({ ok: false, error: 'meeting-transcript-unreadable' });
        expect(parseVtt('WEBVTT\n\nNOTE nothing here\n')).toEqual({ ok: false, error: 'meeting-transcript-empty' });
        expect(parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v A>run <% tp.file.title %></v>\n')).toEqual({ ok: false, error: 'meeting-transcript-unreadable' });
    });
});

describe('parsePlainTranscript', () => {
    it('reads a Teams docx transcript: header lines start turns, the heading and transcription notices are left out', () => {
        const r = parsePlainTranscript(TEAMS_DOCX_TEXT, 'docx');
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.platform).toBe('teams');
        expect(r.value.lines).toEqual([
            { at: 3, speaker: 'Louis Strydom', text: 'Morning everyone. First the budget.' },
            { at: 62, speaker: "Kenneth O'Brien", text: "I'll send the revised numbers by Friday." },
            { at: 3909, speaker: 'Louis Strydom', text: 'Thanks all.' },
        ]);
    });

    it('speaker names with a comma, digits or an email address keep their own turns', () => {
        const teams = parsePlainTranscript('Alice Jones   0:03\nHello there.\nSmith, John   0:10\nI disagree strongly.\nGuest 2   0:20\nMe too.\nann.lee@example.com   0:30\nNoted.\n李明   0:40\n好的。\n', 'docx');
        expect(teams.ok && teams.value.lines.map((l) => [l.speaker, l.text])).toEqual([
            ['Alice Jones', 'Hello there.'], ['Smith, John', 'I disagree strongly.'], ['Guest 2', 'Me too.'], ['ann.lee@example.com', 'Noted.'], ['李明', '好的。'],
        ]);
        const meet = parsePlainTranscript('00:00:00\nAlice Jones: Proposal is ready.\nSmith, John: I object.\n', 'text');
        expect(meet.ok && meet.value.lines.map((l) => l.speaker)).toEqual(['Alice Jones', 'Smith, John']);
    });

    it('an empty turn (a notice or nothing under a header) is dropped and every speaker keeps their turns', () => {
        const r = parsePlainTranscript('Alice Jones   0:00\nAlice Jones started transcription\nBob Smith   0:05\nHi all.\nCarol   0:07\nAlice Jones   0:09\nHello.\n', 'docx');
        expect(r.ok && r.value.lines).toEqual([{ at: 5, speaker: 'Bob Smith', text: 'Hi all.' }, { at: 9, speaker: 'Alice Jones', text: 'Hello.' }]);
    });

    it('a lower-case line with a colon continues the Meet line before it', () => {
        const r = parsePlainTranscript('00:00:00\nAlice: Here is the summary.\nso the plan is: ship friday\nBob: Agreed.\n', 'text');
        expect(r.ok && r.value.lines).toEqual([{ at: 0, speaker: 'Alice', text: 'Here is the summary. so the plan is: ship friday' }, { at: 0, speaker: 'Bob', text: 'Agreed.' }]);
    });

    it('a text line ending in a time after one space is speech, not a turn header', () => {
        const r = parsePlainTranscript('Louis Strydom   0:03\nWe meet again at 3:45\n', 'docx');
        expect(r.ok && r.value.lines).toEqual([{ at: 3, speaker: 'Louis Strydom', text: 'We meet again at 3:45' }]);
    });


    it('a Meet title or a wrapped line before a stamp is not a Teams turn', () => {
        // Teams labelled speech in a one-line Teams transcript stays that turn's text.
        expect(parsePlainTranscript('Alice Smith   0:03\nAction: send report.\nNote: attach figures.\nBob Jones   0:10\nStatus: done.\n', 'docx')).toEqual({ ok: true, value: { platform: 'teams', format: 'docx', lines: [
            { at: 3, speaker: 'Alice Smith', text: 'Action: send report. Note: attach figures.' }, { at: 10, speaker: 'Bob Jones', text: 'Status: done.' },
        ] } });
        const a = parsePlainTranscript('Weekly sync\n00:00:00\nAlice: Hello.\nThanks\n00:05:00\nBob: Bye.\n', 'text');
        expect(a.ok && a.value.platform).toBe('meet');
        expect(a.ok && a.value.lines).toEqual([{ at: 0, speaker: 'Alice', text: 'Hello. Thanks' }, { at: 300, speaker: 'Bob', text: 'Bye.' }]);
        const b = parsePlainTranscript('Alice Smith\n00:00:00\nLouis: Hello.\nBob Jones\n00:05:00\nKenneth: Bye.\n', 'text');
        expect(b.ok && b.value.lines).toEqual([{ at: 0, speaker: 'Louis', text: 'Hello. Bob Jones' }, { at: 300, speaker: 'Kenneth', text: 'Bye.' }]);
    });

    it('reads Teams display names that start in lower case, end in a dot, carry a tenant tag or run long', () => {
        const names = ['van der Berg, Jan', 'de la Cruz, Maria', 'John Smith Jr.', 'Jane Doe [EXT]', 'Bob | Contoso', 'Ann Lee - Contoso', 'María José García López de la Vega'];
        const text = ['Alice Jones   0:01', 'Hi.', ...names.flatMap((n, i) => [`${n}   0:${String(10 + i)}`, `Line ${i}.`])].join('\n');
        const r = parsePlainTranscript(text, 'docx');
        expect(r.ok && r.value.lines.map((l) => [l.speaker, l.text])).toEqual([['Alice Jones', 'Hi.'], ...names.map((n, i) => [n, `Line ${i}.`])]);
    });

    it('a spoken line ending in two spaces and a clock that breaks the time order stays speech', () => {
        const r = parsePlainTranscript('A Person   0:01\nThe score was  3:15\nB Person   0:05\nyes\n', 'docx');
        expect(r.ok && r.value.lines).toEqual([{ at: 1, speaker: 'A Person', text: 'The score was 3:15' }, { at: 5, speaker: 'B Person', text: 'yes' }]);
        const back = parsePlainTranscript('Alice Jones   10:00\nwe are back at  2:00\nBob Smith   10:05\nGood.\n', 'docx');
        expect(back.ok && back.value.lines).toEqual([{ at: 600, speaker: 'Alice Jones', text: 'we are back at 2:00' }, { at: 605, speaker: 'Bob Smith', text: 'Good.' }]);
    });

    it('ordinary speech ending in two spaces and a clock stays speech, in order or not', () => {
        const a = parsePlainTranscript('Alice Smith  1:00\nwe finish at  1:05\nBob Jones  1:10\nok\n', 'docx');
        expect(a.ok && a.value.lines).toEqual([{ at: 60, speaker: 'Alice Smith', text: 'we finish at 1:05' }, { at: 70, speaker: 'Bob Jones', text: 'ok' }]);
        const b = parsePlainTranscript('Alice Smith  0:03\nhello\nBob Jones  0:10\nThanks all, back at  14:30\n', 'docx');
        expect(b.ok && b.value.lines).toEqual([{ at: 3, speaker: 'Alice Smith', text: 'hello' }, { at: 10, speaker: 'Bob Jones', text: 'Thanks all, back at 14:30' }]);
        const c = parsePlainTranscript('Alice Jones   10:00\nBack On Track  2:00\nBob Smith   10:05\nGood.\n', 'docx');
        expect(c.ok && c.value.lines).toEqual([{ at: 600, speaker: 'Alice Jones', text: 'Back On Track 2:00' }, { at: 605, speaker: 'Bob Smith', text: 'Good.' }]);
    });

    it('a real header whose clock steps back a little still starts a turn', () => {
        const r = parsePlainTranscript('Alice Smith  0:10\na\nBob Jones  0:09\nb\nCarol King  0:12\nc\n', 'docx');
        expect(r.ok && r.value.lines.map((l) => [l.speaker, l.text])).toEqual([['Alice Smith', 'a'], ['Bob Jones', 'b'], ['Carol King', 'c']]);
        // Any Teams display name may step back, and each step is measured from the turn accepted just before it.
        const loose = parsePlainTranscript('Alice Jones  0:10\na\nvan der Berg, Jan  0:05\nj\nJane Doe [EXT]  0:02\nd\nBob Smith  0:20\nb\n', 'docx');
        expect(loose.ok && loose.value.lines.map((l) => l.speaker)).toEqual(['Alice Jones', 'van der Berg, Jan', 'Jane Doe [EXT]', 'Bob Smith']);
        const steps = parsePlainTranscript('Alice Jones  1:40\na\nBob Smith  0:50\nb\nCarol King  0:00\nc\n', 'docx');
        expect(steps.ok && steps.value.lines.map((l) => l.speaker)).toEqual(['Alice Jones', 'Bob Smith', 'Carol King']);
        // More than a minute back is not a step: that line stays speech.
        const far = parsePlainTranscript('Alice Jones  5:00\na\nBob Smith  1:00\nb\nCarol King  5:10\nc\n', 'docx');
        expect(far.ok && far.value.lines.map((l) => [l.speaker, l.text])).toEqual([['Alice Jones', 'a Bob Smith 1:00 b'], ['Carol King', 'c']]);
    });

    it('reads a phone dial-in as a Teams speaker', () => {
        const r = parsePlainTranscript('Alice Smith  0:03\nhi\n+44 20 7946 0000  0:09\ncalling in\nBob Jones  0:15\nok\n', 'docx');
        expect(r.ok && r.value.lines.map((l) => l.speaker)).toEqual(['Alice Smith', '+44 20 7946 0000', 'Bob Jones']);
    });

    it('a single Teams turn with labelled lines stays one Teams turn', () => {
        const r = parsePlainTranscript('Alice Smith  0:03\nNotes for today\nAction: send deck\nOwner: Bob\n', 'docx');
        expect(r).toEqual({ ok: true, value: { platform: 'teams', format: 'docx', lines: [{ at: 3, speaker: 'Alice Smith', text: 'Notes for today Action: send deck Owner: Bob' }] } });
    });

    it('header-shaped title lines above a Meet transcript leave it a Meet transcript', () => {
        const a = parsePlainTranscript('Weekly sync  10:30\nEnds Late  11:30\n00:00:00\nAlice: hi\nBob: hello\nCarol: hey\n00:05:00\nAlice: bye\n', 'docx');
        expect(a.ok && a.value.platform).toBe('meet');
        expect(a.ok && a.value.lines.map((l) => l.speaker)).toEqual(['Alice', 'Bob', 'Carol', 'Alice']);
        const b = parsePlainTranscript('Weekly sync  10:30\n00:00:00\nAlice: hi there everyone\n', 'docx');
        expect(b.ok && b.value.platform).toBe('meet');
    });

    it('one header-shaped line in a Meet transcript does not make it a Teams transcript', () => {
        const r = parsePlainTranscript('Weekly sync  10:30\n00:00:00\nAlice Jones: Hi\nBob Smith: Hello\n00:05:00\nAlice Jones: Bye.\n', 'docx');
        expect(r.ok && r.value.platform).toBe('meet');
        expect(r.ok && r.value.lines).toEqual([{ at: 0, speaker: 'Alice Jones', text: 'Hi' }, { at: 0, speaker: 'Bob Smith', text: 'Hello' }, { at: 300, speaker: 'Alice Jones', text: 'Bye.' }]);
    });

    it('HTML and embeds in a transcript stay text: no remote image or link renders', () => {
        const vtt = parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Alice Jones>&lt;img src="https://x.example/t.png"&gt; look\n\n00:00:03.000 --> 00:00:04.000\n<v Bob Smith>![](https://x.example/p.png) and ![[Secret note]]\n');
        expect(vtt.ok && vtt.value.lines.map((l) => l.text)).toEqual(['&lt;img src="https://x.example/t.png"> look', '!\\[](https://x.example/p.png) and !\\[[Secret note]]']);
        const plain = parsePlainTranscript('Alice Jones   0:03\n<a href="https://x.example">click</a>\n', 'docx');
        expect(plain.ok && plain.value.lines[0].text).toBe('&lt;a href="https://x.example">click&lt;/a>');
    });

    it('a Meet transcript with a short line before a stamp stays a Meet transcript', () => {
        const r = parsePlainTranscript('Transcript\n00:00:00\nLouis: Hello.\nThanks\n00:05:00\nKenneth: Bye.\nOkay\n00:10:00\nLouis: Done.\n', 'text');
        expect(r.ok && r.value.platform).toBe('meet');
        expect(r.ok && r.value.lines.map((l) => l.speaker)).toEqual(['Louis', 'Kenneth', 'Louis']);
    });


    it('reads a Meet transcript: stamps move the clock, wrapped lines continue', () => {
        const r = parsePlainTranscript(MEET_TEXT, 'text');
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.platform).toBe('meet');
        expect(r.value.lines).toEqual([
            { at: 0, speaker: 'Louis Strydom', text: 'Welcome to the kickoff.' },
            { at: 0, speaker: "Kenneth O'Brien", text: 'Thanks. I will draft the plan and share it tomorrow.' },
            { at: 300, speaker: 'Louis Strydom', text: "Great, let's close." },
        ]);
    });

    it('refuses a document that is not a transcript, and an empty one', () => {
        expect(parsePlainTranscript('Shopping list\nMilk\nEggs\nBread', 'text')).toEqual({ ok: false, error: 'meeting-transcript-unreadable' });
        expect(parsePlainTranscript('Agenda: budget\nSome long notes that are not speech at all.\nMore notes.\nAnd more notes.', 'text').ok).toBe(false);
        expect(parseMeetingTranscript('  \n\n', 'docx')).toEqual({ ok: false, error: 'meeting-transcript-empty' });
        expect(parsePlainTranscript('Louis Strydom started transcription\nLouis Strydom   0:03\nLouis Strydom stopped transcription\n', 'docx')).toEqual({ ok: false, error: 'meeting-transcript-empty' });
    });

    it('routes VTT text by its header whatever the extension, and refuses non-VTT text named .vtt', () => {
        expect(parseMeetingTranscript(ZOOM_VTT, 'text').ok).toBe(true);
        expect(parseMeetingTranscript(MEET_TEXT, 'vtt')).toEqual({ ok: false, error: 'meeting-transcript-unreadable' });
    });
});

describe('a copy with the time before the name', () => {
    const TEXT = 'Planning call\n\n[0:00] Berg, Anna started transcription\n\n[0:05] Holm, Maren\nShall we start?\n\n[1:02] Berg, Anna (External)\nYes.\nOne thing first.\n\n[1:10] Holm, Maren\nGo on.\n';

    it('reads the turns with their names and times', () => {
        const r = parsePlainTranscript(TEXT, 'text');
        expect(r.ok && r.value.platform).toBe('teams');
        expect(r.ok && r.value.lines).toEqual([
            { at: 5, speaker: 'Holm, Maren', text: 'Shall we start?' },
            { at: 62, speaker: 'Berg, Anna (External)', text: 'Yes. One thing first.' },
            { at: 70, speaker: 'Holm, Maren', text: 'Go on.' },
        ]);
    });

    it('such lines inside a normal transcript stay speech', () => {
        const r = parsePlainTranscript('Holm, Maren   0:03\nLook at this:\n[0:05] Berg, Anna\n[0:09] Berg, Anna\n\nBerg, Anna   0:20\nFine.\n', 'text');
        expect(r.ok && r.value.platform).toBe('teams');
        expect(r.ok && r.value.lines.map((l) => [l.at, l.speaker])).toEqual([[3, 'Holm, Maren'], [20, 'Berg, Anna']]);
        expect(r.ok && r.value.lines[0].text).toContain('Look at this:');
    });

    it('one such line is speech', () => {
        expect(parsePlainTranscript('Shopping list\n[0:05] Holm, Maren\nMilk\nEggs\n', 'text').ok).toBe(false);
    });
});
