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
