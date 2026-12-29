// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Compact video quality snapshots taken from a track's RTCStatsReport, and the
// rules for when a change between two of them is worth a log line.

export type VideoLayer = {
    rid?: string;
    width?: number;
    height?: number;
    fps: number;
};

export type VideoStatsSnapshot = {
    layers: VideoLayer[];

    // Local only: why the encoder is sending less than it was asked to.
    limit?: string;

    // Remote only: cumulative counters from the receiver.
    freezes?: number;
    dropped?: number;
};

export type VideoStatsDirection = 'local' | 'remote';

// fps jitters by a frame or two around its target (screen share hovers around
// 14-15 at a nominal 15), so smaller swings are not logged.
export const FPS_CHANGE_THRESHOLD = 5;

export const VIDEO_STATS_LOG_INTERVAL_MS = 60_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isVideoRTP(stat: any, type: string): boolean {
    return stat.type === type && (stat.kind === 'video' || stat.mediaType === 'video');
}

// videoStatsFromReport summarizes the video RTP streams in one track's stats
// report: the outbound layers we send for a local track, or the inbound stream
// we receive for a remote one. Returns null when the report has no video stream.
export function videoStatsFromReport(report: RTCStatsReport, direction: VideoStatsDirection): VideoStatsSnapshot | null {
    if (direction === 'local') {
        return localVideoStats(report);
    }
    return remoteVideoStats(report);
}

function localVideoStats(report: RTCStatsReport): VideoStatsSnapshot | null {
    let found = false;
    let limit: string | undefined;
    const layers: VideoLayer[] = [];
    report.forEach((stat) => {
        if (!isVideoRTP(stat, 'outbound-rtp')) {
            return;
        }
        found = true;

        // A layer the sender has turned off (simulcast layer dropped for
        // bandwidth, or paused upstream) is not part of what's being sent.
        if (stat.active === false || !stat.frameWidth) {
            return;
        }

        layers.push({
            rid: stat.rid,
            width: stat.frameWidth,
            height: stat.frameHeight,
            fps: Math.round(stat.framesPerSecond ?? 0),
        });

        // Layers usually agree; prefer a real reason over 'none' if they don't.
        if (stat.qualityLimitationReason && (!limit || limit === 'none')) {
            limit = stat.qualityLimitationReason;
        }
    });

    if (!found) {
        return null;
    }

    layers.sort((a, b) => (a.rid ?? '').localeCompare(b.rid ?? ''));
    return {layers, limit};
}

function remoteVideoStats(report: RTCStatsReport): VideoStatsSnapshot | null {
    let snapshot: VideoStatsSnapshot | null = null;
    report.forEach((stat) => {
        if (snapshot || !isVideoRTP(stat, 'inbound-rtp')) {
            return;
        }

        snapshot = {
            layers: stat.frameWidth ? [{
                width: stat.frameWidth,
                height: stat.frameHeight,
                fps: Math.round(stat.framesPerSecond ?? 0),
            }] : [],
            freezes: stat.freezeCount,
            dropped: stat.framesDropped,
        };
    });
    return snapshot;
}

function ridsOf(snapshot: VideoStatsSnapshot): string {
    return snapshot.layers.map((l) => l.rid ?? '').join(',');
}

// videoStatsChanged reports whether next differs enough from the last logged
// snapshot to log again. A track that hasn't sent or received a frame yet has
// nothing worth logging, so the first line waits for frames.
export function videoStatsChanged(prev: VideoStatsSnapshot | undefined, next: VideoStatsSnapshot): boolean {
    if (!prev) {
        return next.layers.length > 0;
    }

    if (prev.layers.length !== next.layers.length || ridsOf(prev) !== ridsOf(next) || prev.limit !== next.limit) {
        return true;
    }

    if ((next.freezes ?? 0) > (prev.freezes ?? 0)) {
        return true;
    }

    return next.layers.some((layer, i) => {
        const before = prev.layers[i];
        return layer.width !== before.width ||
            layer.height !== before.height ||
            Math.abs(layer.fps - before.fps) >= FPS_CHANGE_THRESHOLD;
    });
}

// formatVideoStats is the log payload for a snapshot, kept to a few short
// fields so a line stays inside the logger's 256-character cap per object.
// Layers render as "rid:WxH@fps", or "WxH@fps" when there's no rid.
export function formatVideoStats(sid: string, snapshot: VideoStatsSnapshot): Record<string, unknown> {
    const layers = snapshot.layers.map((l) => {
        const size = `${l.width}x${l.height}@${l.fps}`;
        return l.rid ? `${l.rid}:${size}` : size;
    }).join(',');

    const out: Record<string, unknown> = {sid, layers};
    if (snapshot.limit !== undefined) {
        out.limit = snapshot.limit;
    }
    if (snapshot.freezes !== undefined) {
        out.freezes = snapshot.freezes;
    }
    if (snapshot.dropped !== undefined) {
        out.dropped = snapshot.dropped;
    }
    return out;
}

type LoggedVideoStats = {
    snapshot: VideoStatsSnapshot;
    at: number;
};

// VideoStatsLogTracker remembers, per track, the snapshot last logged and when,
// and decides whether a new snapshot gets a log line: only on a change against
// the last logged values, and at most once per VIDEO_STATS_LOG_INTERVAL_MS per
// track. A change held back by the interval is not lost: it is still different
// from the last logged snapshot when the interval ends.
export class VideoStatsLogTracker {
    private logged = new Map<string, LoggedVideoStats>();

    shouldLog(key: string, snapshot: VideoStatsSnapshot, now: number): boolean {
        const last = this.logged.get(key);
        if (last && now - last.at < VIDEO_STATS_LOG_INTERVAL_MS) {
            return false;
        }
        if (!videoStatsChanged(last?.snapshot, snapshot)) {
            return false;
        }
        this.logged.set(key, {snapshot, at: now});
        return true;
    }

    // retain forgets every track not in keys, so a track that is muted,
    // unpublished or unsubscribed logs afresh when it comes back.
    retain(keys: Set<string>) {
        for (const key of this.logged.keys()) {
            if (!keys.has(key)) {
                this.logged.delete(key);
            }
        }
    }

    clear() {
        this.logged.clear();
    }
}
