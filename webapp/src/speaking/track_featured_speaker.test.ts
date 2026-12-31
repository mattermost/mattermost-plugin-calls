// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {FEATURED_SPEAKER_SWITCH_DELAY_MS, trackFeaturedSpeaker} from './track_featured_speaker';

describe('trackFeaturedSpeaker', () => {
    let onChange: jest.Mock;
    let speaking: Set<string>;
    let muted: Set<string>;
    let inCall: Set<string>;

    const track = (options: {leaveOut?: () => string; waitAfterSilence?: boolean} = {}) => trackFeaturedSpeaker({
        canFeature: (sessionID) => inCall.has(sessionID) && !muted.has(sessionID),
        speakingIDs: () => [...speaking],
        onChange,
        ...options,
    });

    // LiveKit hears these sessions, loudest first, and they count as speaking from that moment.
    const hear = (tracker: ReturnType<typeof track>, ...loudestFirst: string[]) => {
        tracker.heard(loudestFirst);
        for (const sessionID of loudestFirst) {
            if (!speaking.has(sessionID) && inCall.has(sessionID) && !muted.has(sessionID)) {
                speaking.add(sessionID);
                tracker.speakingChanged();
            }
        }
    };

    const stopSpeaking = (tracker: ReturnType<typeof track>, sessionID: string) => {
        speaking.delete(sessionID);
        tracker.speakingChanged();
    };

    const featured = () => onChange.mock.calls[onChange.mock.calls.length - 1]?.[0];

    const featureA = () => {
        const tracker = track();
        hear(tracker, 'a');
        return tracker;
    };

    beforeEach(() => {
        jest.useFakeTimers();
        onChange = jest.fn();
        speaking = new Set();
        muted = new Set();
        inCall = new Set(['a', 'b', 'c', 'me', 'm']);
        muted.add('m');
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    test('takes over from someone still speaking after a second', () => {
        expect(FEATURED_SPEAKER_SWITCH_DELAY_MS).toBe(1000);
    });

    test('features the first person to speak at once', () => {
        featureA();

        expect(onChange.mock.calls).toEqual([['a']]);
    });

    test('keeps the featured speaker through a cough from someone louder', () => {
        const tracker = featureA();

        hear(tracker, 'b', 'a');
        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS / 2);
        hear(tracker, 'a');
        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS * 2);

        expect(onChange.mock.calls).toEqual([['a']]);
    });

    test('hands over to someone who stays loudest for the switch delay while the featured speaker still speaks', () => {
        const tracker = featureA();

        hear(tracker, 'b', 'a');
        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS - 1);
        expect(featured()).toBe('a');

        jest.advanceTimersByTime(1);
        expect(featured()).toBe('b');
    });

    test('restarts the wait when someone else becomes loudest first', () => {
        const tracker = featureA();

        hear(tracker, 'b', 'a');
        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS / 2);
        hear(tracker, 'c', 'b', 'a');
        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS / 2);
        expect(featured()).toBe('a');

        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS / 2);
        expect(featured()).toBe('c');
    });

    test('moves at once to the loudest person still speaking when the featured speaker stops', () => {
        const tracker = featureA();
        hear(tracker, 'b');

        stopSpeaking(tracker, 'a');

        expect(onChange.mock.calls).toEqual([['a'], ['b']]);
    });

    test('moves to anyone still speaking when LiveKit hears nobody', () => {
        const tracker = featureA();
        hear(tracker, 'b', 'a');
        tracker.heard([]);

        stopSpeaking(tracker, 'a');

        expect(featured()).toBe('b');
    });

    test('keeps the featured speaker when nobody else is speaking', () => {
        const tracker = featureA();
        tracker.heard([]);

        stopSpeaking(tracker, 'a');
        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS * 5);

        expect(onChange.mock.calls).toEqual([['a']]);
    });

    test('features the next person to speak at once after a silence', () => {
        const tracker = featureA();
        tracker.heard([]);
        stopSpeaking(tracker, 'a');

        hear(tracker, 'b');

        expect(onChange.mock.calls).toEqual([['a'], ['b']]);
    });

    test('moves at once to the loudest person still speaking when the featured speaker mutes', () => {
        const tracker = featureA();
        hear(tracker, 'b', 'a');

        muted.add('a');
        stopSpeaking(tracker, 'a');

        expect(featured()).toBe('b');
    });

    test('drops a pending takeover by someone who mutes', () => {
        const tracker = featureA();
        hear(tracker, 'b', 'a');
        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS / 2);

        muted.add('b');
        stopSpeaking(tracker, 'b');
        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS);

        expect(onChange.mock.calls).toEqual([['a']]);
    });

    test('moves to someone still speaking when the featured speaker leaves', () => {
        const tracker = featureA();
        hear(tracker, 'b', 'a');

        inCall.delete('a');
        speaking.delete('a');
        tracker.left('a');

        expect(featured()).toBe('b');
    });

    test('drops a pending takeover by someone who leaves', () => {
        const tracker = featureA();
        hear(tracker, 'b', 'a');
        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS / 2);

        inCall.delete('b');
        speaking.delete('b');
        tracker.left('b');
        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS);

        expect(onChange.mock.calls).toEqual([['a']]);
    });

    test('features nobody when the featured speaker leaves and nobody else is speaking', () => {
        const tracker = featureA();

        inCall.delete('a');
        speaking.delete('a');
        tracker.left('a');

        expect(onChange.mock.calls).toEqual([['a'], [null]]);
    });

    test.each([
        ['a muted session', 'm'],
        ['someone not in the call', 'stranger'],
    ])('never features %s', (_, sessionID) => {
        const tracker = track();

        tracker.heard([sessionID]);
        tracker.speakingChanged();
        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS);

        expect(onChange).not.toHaveBeenCalled();
    });

    test('never features someone LiveKit hears before they count as speaking', () => {
        const tracker = track();

        tracker.heard(['a']);
        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS);

        expect(onChange).not.toHaveBeenCalled();
    });

    test('can leave a session out', () => {
        const tracker = track({leaveOut: () => 'me'});

        hear(tracker, 'me', 'a');

        expect(onChange.mock.calls).toEqual([['a']]);
    });

    describe('waiting after a silence, as a video stage does', () => {
        const featureAAfterWait = () => {
            const tracker = track({waitAfterSilence: true});
            hear(tracker, 'a');
            jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS);
            return tracker;
        };

        const goQuiet = (tracker: ReturnType<typeof track>, sessionID: string) => {
            tracker.heard([]);
            stopSpeaking(tracker, sessionID);
        };

        test('waits for the switch delay before featuring the first person to speak', () => {
            const tracker = track({waitAfterSilence: true});

            hear(tracker, 'a');
            jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS - 1);
            expect(onChange).not.toHaveBeenCalled();

            jest.advanceTimersByTime(1);
            expect(onChange.mock.calls).toEqual([['a']]);
        });

        test('keeps the featured speaker when someone coughs during a silence', () => {
            const tracker = featureAAfterWait();
            goQuiet(tracker, 'a');

            hear(tracker, 'b');
            jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS / 2);
            tracker.heard([]);
            jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS);
            stopSpeaking(tracker, 'b');

            expect(onChange.mock.calls).toEqual([['a']]);
        });

        test('hands over after a silence to someone who stays loudest for the switch delay', () => {
            const tracker = featureAAfterWait();
            goQuiet(tracker, 'a');

            hear(tracker, 'b');
            jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS - 1);
            expect(featured()).toBe('a');

            jest.advanceTimersByTime(1);
            expect(featured()).toBe('b');
        });

        test('waits for the switch delay when the featured speaker mutes', () => {
            const tracker = featureAAfterWait();
            hear(tracker, 'b', 'a');

            muted.add('a');
            stopSpeaking(tracker, 'a');
            expect(featured()).toBe('a');

            jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS);
            expect(featured()).toBe('b');
        });

        test('still moves at once when the featured speaker leaves', () => {
            const tracker = featureAAfterWait();
            hear(tracker, 'b', 'a');

            inCall.delete('a');
            speaking.delete('a');
            tracker.left('a');

            expect(featured()).toBe('b');
        });
    });

    test('does nothing after it is stopped', () => {
        const tracker = featureA();
        hear(tracker, 'b', 'a');

        tracker.stop();
        jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS);
        stopSpeaking(tracker, 'a');
        inCall.delete('a');
        tracker.left('a');

        expect(onChange.mock.calls).toEqual([['a']]);
    });
});
