// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {isFIPSEnabled, liveCaptionsEnabled, recordingsEnabled, transcriptionsEnabled} from 'src/selectors';

const stateWith = (callsConfig: Record<string, unknown>) => ({
    'plugins-com.mattermost.calls_v2': {callsConfig},
} as any);

describe('FIPS selectors', () => {
    const allEnabled = {EnableRecordings: true, EnableTranscriptions: true, EnableLiveCaptions: true};

    test.each([
        [false, true],
        [true, false],
    ])('FIPSEnabled=%s => recording features enabled=%s', (fips, expected) => {
        const state = stateWith({...allEnabled, FIPSEnabled: fips});

        expect(isFIPSEnabled(state)).toBe(fips);
        expect(recordingsEnabled(state)).toBe(expected);
        expect(transcriptionsEnabled(state)).toBe(expected);
        expect(liveCaptionsEnabled(state)).toBe(expected);
    });

    test('a server that does not send FIPSEnabled is treated as non-FIPS', () => {
        const state = stateWith(allEnabled);

        expect(isFIPSEnabled(state)).toBe(false);
        expect(recordingsEnabled(state)).toBe(true);
    });
});
