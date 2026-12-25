// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {newRTCLocalInboundStats, newRTCLocalOutboundStats, parseRTCStats} from './rtc_stats';

const videoOutbound = {
    type: 'outbound-rtp',
    ssrc: 1,
    kind: 'video',
    packetsSent: 10,
    rid: 'h',
    frameWidth: 1920,
    frameHeight: 1080,
    framesPerSecond: 15,
    qualityLimitationReason: 'bandwidth',
    qualityLimitationResolutionChanges: 2,
    qualityLimitationDurations: {none: 1},
};

const videoInbound = {
    type: 'inbound-rtp',
    ssrc: 2,
    kind: 'video',
    packetsReceived: 10,
    frameWidth: 1280,
    frameHeight: 720,
    framesPerSecond: 30,
    framesDropped: 3,
    freezeCount: 1,
    totalFreezesDuration: 0.5,
    decoderImplementation: 'libvpx',
};

describe('rtc_stats video fields', () => {
    test('outbound video carries layer, resolution, fps and quality limitation', () => {
        expect(newRTCLocalOutboundStats(videoOutbound)).toMatchObject({
            rid: 'h',
            frameWidth: 1920,
            frameHeight: 1080,
            framesPerSecond: 15,
            qualityLimitationReason: 'bandwidth',
            qualityLimitationResolutionChanges: 2,
        });
    });

    test('inbound video carries resolution, fps, drops and freezes', () => {
        expect(newRTCLocalInboundStats(videoInbound)).toMatchObject({
            frameWidth: 1280,
            frameHeight: 720,
            framesPerSecond: 30,
            framesDropped: 3,
            freezeCount: 1,
            totalFreezesDuration: 0.5,
        });
    });

    test('bulky fields stay out of the call-end object', () => {
        expect(newRTCLocalOutboundStats(videoOutbound)).not.toHaveProperty('qualityLimitationDurations');
        expect(newRTCLocalInboundStats(videoInbound)).not.toHaveProperty('decoderImplementation');
    });

    test.each([
        ['outbound', newRTCLocalOutboundStats, ['rid', 'frameWidth', 'qualityLimitationReason']],
        ['inbound', newRTCLocalInboundStats, ['frameWidth', 'freezeCount', 'framesDropped']],
    ] as const)('%s audio keeps the original field list', (_, parse, videoOnly) => {
        const stats = parse({kind: 'audio', frameWidth: 1, rid: 'x', freezeCount: 1});

        for (const field of videoOnly) {
            expect(stats).not.toHaveProperty(field);
        }
    });

    test('parseRTCStats puts video fields under each ssrc', () => {
        const stats = parseRTCStats(new Map<string, unknown>([['o', videoOutbound], ['i', videoInbound]]) as RTCStatsReport);

        expect(stats.ssrcStats[1].local.out?.frameWidth).toBe(1920);
        expect(stats.ssrcStats[2].local.in?.freezeCount).toBe(1);
    });
});
