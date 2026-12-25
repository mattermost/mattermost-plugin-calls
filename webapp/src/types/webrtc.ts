// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// RTC stats types originally vendored from @mattermost/calls-common
// (src/types/webrtc.ts). parseRTCStats (src/rtc_stats.ts) produces these from a
// standard RTCStatsReport. The optional video fields are set only for video
// streams.

export type SSRCStats = {
    [key: number]: {
        local: RTCLocalStats;
        remote: RTCRemoteStats;
    }
}

export type ICEStats = {
    [key: string]: RTCCandidatePairStats[];
}

export type RTCStats = {
    ssrcStats: SSRCStats;
    iceStats: ICEStats;
};

export type RTCLocalStats = {
    in?: RTCLocalInboundStats;
    out?: RTCLocalOutboundStats;
}

export type RTCRemoteStats = {
    in?: RTCRemoteInboundStats;
    out?: RTCRemoteOutboundStats;
}

export type RTCLocalInboundStats = {
    timestamp: number;
    kind: string;
    packetsReceived: number;
    bytesReceived: number;
    packetsLost: number;
    packetsDiscarded: number;
    jitter: number;
    jitterBufferDelay: number;
    frameWidth?: number;
    frameHeight?: number;
    framesPerSecond?: number;
    framesDropped?: number;
    freezeCount?: number;
    totalFreezesDuration?: number;
}

export type RTCLocalOutboundStats = {
    timestamp: number;
    kind: string;
    packetsSent: number;
    bytesSent: number;
    retransmittedPacketsSent: number;
    retransmittedBytesSent: number;
    nackCount: number;
    targetBitrate: number;
    rid?: string;
    frameWidth?: number;
    frameHeight?: number;
    framesPerSecond?: number;
    qualityLimitationReason?: string;
    qualityLimitationResolutionChanges?: number;
}

export type RTCRemoteInboundStats = {
    timestamp: number;
    kind: string;
    packetsLost: number;
    fractionLost: number;
    jitter: number;
    roundTripTime: number;
}

export type RTCRemoteOutboundStats = {
    timestamp: number;
    kind: string;
    packetsSent: number;
    bytesSent: number;
}

// This should be in lib.dom.d.ts
export type RTCIceCandidateStats = {
    candidateType: string;
    protocol: string;
    port: number;
}

export type RTCCandidatePairStats = {
    id: string;
    timestamp: number;
    priority?: number;
    packetsSent: number;
    packetsReceived: number;
    currentRoundTripTime: number;
    totalRoundTripTime: number;
    nominated?: boolean;
    state: RTCStatsIceCandidatePairState;
    local?: RTCIceCandidateStats;
    remote?: RTCIceCandidateStats;
}
