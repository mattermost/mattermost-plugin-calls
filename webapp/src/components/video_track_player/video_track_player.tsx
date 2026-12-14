// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {VideoTrack} from 'livekit-client';
import React, {useEffect, useRef, VideoHTMLAttributes} from 'react';
import {isCallsPopOut} from 'src/utils';

type Props = {
    track: VideoTrack | null;
    onPlaying?: () => void;
    onDimensions?: (width: number, height: number) => void;
} & VideoHTMLAttributes<HTMLVideoElement>;

// Plays a LiveKit video track through attach(). onPlaying fires once frames
// are actually showing, which can be well after the track exists. onDimensions reports
// the frame size, which changes when the sender rotates or changes resolution.
export default function VideoTrackPlayer({track, onPlaying, onDimensions, ...attrs}: Props) {
    const videoRef = useRef<HTMLVideoElement>(null);
    const onPlayingRef = useRef(onPlaying);
    onPlayingRef.current = onPlaying;
    const onDimensionsRef = useRef(onDimensions);
    onDimensionsRef.current = onDimensions;

    useEffect(() => {
        const video = videoRef.current;
        if (!track || !video) {
            return;
        }

        const handlePlaying = () => onPlayingRef.current?.();
        const handleDimensions = () => {
            if (video.videoWidth > 0 && video.videoHeight > 0) {
                onDimensionsRef.current?.(video.videoWidth, video.videoHeight);
            }
        };
        video.addEventListener('playing', handlePlaying);
        video.addEventListener('loadeddata', handlePlaying);

        // loadedmetadata gives the first frame size; resize reports later changes, such as
        // the sender rotating or changing resolution, and doesn't reliably fire for the first.
        video.addEventListener('loadedmetadata', handleDimensions);
        video.addEventListener('resize', handleDimensions);
        track.attach(video);

        // In the call window the track belongs to the opener, whose instanceof checks miss this
        // window's <video>, so attach() skips its inline setup and the deferred play Firefox needs.
        let playTimeout: number | undefined;
        if (isCallsPopOut()) {
            video.playsInline = true;
            playTimeout = window.setTimeout(() => {
                video.play().catch(() => undefined);
            }, 0);
        }

        return () => {
            window.clearTimeout(playTimeout);
            video.removeEventListener('playing', handlePlaying);
            video.removeEventListener('loadeddata', handlePlaying);
            video.removeEventListener('loadedmetadata', handleDimensions);
            video.removeEventListener('resize', handleDimensions);
            track.detach(video);
        };
    }, [track]);

    return (
        <video
            {...attrs}
            ref={videoRef}
        />
    );
}
