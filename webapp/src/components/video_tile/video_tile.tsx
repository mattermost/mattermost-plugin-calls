// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './video_tile.scss';

import {UserSessionState} from '@mattermost/calls-common/lib/types';
import HandRightIcon from '@mattermost/compass-icons/components/hand-right';
import {UserProfile} from '@mattermost/types/users';
import classNames from 'classnames';
import type {VideoTrack} from 'livekit-client';
import {Client4} from 'mattermost-redux/client';
import React, {RefObject, useEffect, useRef, useState} from 'react';
import {Overlay, Tooltip} from 'react-bootstrap';
import {defineMessage, MessageDescriptor, useIntl} from 'react-intl';
import {CameraState} from 'src/clients/call/types';
import Avatar from 'src/components/avatar/avatar';
import {HostBadge} from 'src/components/badge';
import MutedIcon from 'src/components/icons/muted_icon';
import ScreenIcon from 'src/components/icons/screen_icon';
import UnmutedIcon from 'src/components/icons/unmuted_icon';
import VideoTrackPlayer from 'src/components/video_track_player/video_track_player';
import type {ConnectionState} from 'src/state/connection_quality/reducer';
import {getUserDisplayName} from 'src/utils';

import TileReaction, {TILE_REACTION_MS} from './tile_reaction';
import {getVideoObjectFit, Size} from './video_object_fit';

export type VideoTileSize = 'stage' | 'large' | 'small';

export type VideoTileState = 'video' | 'off' | 'loading' | 'poor' | 'reconnecting';

export type Props = {
    session: UserSessionState;
    profile?: UserProfile;
    track: VideoTrack | null;
    cameraState: CameraState;
    connectionState: ConnectionState;
    size: VideoTileSize;
    isSelf?: boolean;
    isHost?: boolean;
    isMirrored?: boolean;
    isSharingScreen?: boolean;
    hideMuteState?: boolean;
    hideName?: boolean;
    hideOverlays?: boolean;
    className?: string;

    // Replaces the server's profile picture URL, for pages that can't load it with a session (the recorder).
    // An empty string means the picture isn't available yet, so no avatar is drawn.
    avatarURL?: string;
};

export const AVATAR_SIZE_PX: Record<VideoTileSize, number> = {
    stage: 128,
    large: 72,
    small: 32,
};

const AVATAR_FONT_SIZE_PX: Record<VideoTileSize, number> = {
    stage: 40,
    large: 24,
    small: 12,
};

const REACTION_EMOJI_SIZE_PX: Record<VideoTileSize, number> = {
    stage: 64,
    large: 40,
    small: 24,
};

// A reaction pops on the tile for a few seconds; the reaction stream keeps it for longer.
function useTileReaction(reaction: UserSessionState['reaction']) {
    const [shown, setShown] = useState(reaction);

    useEffect(() => {
        setShown(reaction);
        if (!reaction) {
            return undefined;
        }
        const timer = window.setTimeout(() => setShown(undefined), TILE_REACTION_MS);
        return () => window.clearTimeout(timer);
    }, [reaction]);

    return shown;
}

// Only the stage tile changes shape freely; the other sizes are a fixed 16:9 and always fill.
function useStageTileSize(ref: RefObject<HTMLDivElement>, enabled: boolean) {
    const [size, setSize] = useState<Size | null>(null);

    useEffect(() => {
        const el = ref.current;
        if (!enabled || !el) {
            setSize(null);
            return undefined;
        }
        const measure = () => {
            const width = el.clientWidth;
            const height = el.clientHeight;
            if (width <= 0 || height <= 0) {
                return;
            }
            setSize((prev) => (prev && prev.width === width && prev.height === height ? prev : {width, height}));
        };
        measure();
        if (typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [ref, enabled]);

    return size;
}

const TILE_STATES: Record<CameraState, (hasFrames: boolean, connectionState: ConnectionState) => VideoTileState> = {
    [CameraState.Off]: () => 'off',
    [CameraState.Loading]: () => 'loading',
    [CameraState.Ready]: (hasFrames, connectionState) => {
        if (!hasFrames) {
            return 'loading';
        }
        return connectionState === 'poor' ? 'poor' : 'video';
    },
};

// hasFrames is false until the video element is actually playing, which can lag the track.
const getVideoTileState = (cameraState: CameraState, hasFrames: boolean, connectionState: ConnectionState): VideoTileState => {
    if (connectionState === 'reconnecting') {
        return 'reconnecting';
    }
    return TILE_STATES[cameraState](hasFrames, connectionState);
};

const CAMERA_STATUS_MESSAGES: Record<CameraState, MessageDescriptor> = {
    [CameraState.Off]: defineMessage({defaultMessage: 'camera off'}),
    [CameraState.Loading]: defineMessage({defaultMessage: 'camera connecting'}),
    [CameraState.Ready]: defineMessage({defaultMessage: 'camera on'}),
};

const CONNECTION_STATUS_MESSAGES: Record<ConnectionState, MessageDescriptor | null> = {
    good: null,
    poor: defineMessage({defaultMessage: 'poor connection'}),
    reconnecting: defineMessage({defaultMessage: 'reconnecting'}),
};

const STATUS_TEXT_MESSAGES: Record<VideoTileState, MessageDescriptor | null> = {
    loading: defineMessage({defaultMessage: 'Connecting…'}),
    reconnecting: defineMessage({defaultMessage: 'Reconnecting…'}),
    video: null,
    off: null,
    poor: null,
};

export default function VideoTile({
    session,
    profile,
    track,
    cameraState,
    connectionState,
    size,
    isSelf = false,
    isHost = false,
    isMirrored = false,
    isSharingScreen = false,
    hideMuteState = false,
    hideName = false,
    hideOverlays = false,
    className,
    avatarURL,
}: Props) {
    const {formatMessage} = useIntl();
    const tileRef = useRef<HTMLDivElement>(null);
    const videoWrapperRef = useRef<HTMLDivElement>(null);
    const poorBadgeRef = useRef<HTMLDivElement>(null);
    const [playingTrack, setPlayingTrack] = useState<VideoTrack | null>(null);
    const [showPoorTooltip, setShowPoorTooltip] = useState(false);
    const [videoSize, setVideoSize] = useState<Size | null>(null);
    const isStage = size === 'stage';
    const stageTileSize = useStageTileSize(tileRef, isStage);
    const fitContain = isStage && getVideoObjectFit(videoSize, stageTileSize) === 'contain';

    const handleVideoPlaying = () => setPlayingTrack(track);

    const handleVideoDimensions = (width: number, height: number) => {
        setVideoSize((prev) => (prev && prev.width === width && prev.height === height ? prev : {width, height}));
    };

    const showVideo = cameraState === CameraState.Ready && Boolean(track);
    const hasFrames = showVideo && playingTrack === track;
    const tileState = getVideoTileState(cameraState, hasFrames, connectionState);

    // A poor connection usually still delivers frames, and our own camera never goes over the network.
    const isFrozen = hasFrames && !isSelf && connectionState === 'reconnecting';

    const isMuted = !session.unmuted;
    const isSpeaking = Boolean(session.voice);
    const isHandRaised = session.raised_hand > 0;
    const reaction = useTileReaction(session.reaction);

    // LiveKit reuses the same track when a camera comes back on, so it has to play again before it counts
    // as showing; otherwise the video skips its fade-in and the avatar goes before any frame arrives.
    useEffect(() => {
        if (!showVideo) {
            setPlayingTrack(null);
        }
    }, [showVideo]);

    // Holds the last frame on screen while reconnecting.
    useEffect(() => {
        const video = videoWrapperRef.current?.querySelector('video');
        if (!video) {
            return;
        }
        if (isFrozen) {
            video.pause();
        } else if (hasFrames && video.paused) {
            video.play().catch(() => undefined);
        }
    }, [isFrozen, hasFrames]);

    const displayName = getUserDisplayName(profile) || formatMessage({defaultMessage: 'Unknown user'});
    const name = isSelf ? `${displayName} ${formatMessage({defaultMessage: '(you)'})}` : displayName;

    // A ready camera is still connecting until its first frame plays.
    const cameraStatus = () => formatMessage(CAMERA_STATUS_MESSAGES[cameraState === CameraState.Ready && !hasFrames ? CameraState.Loading : cameraState]);

    const connectionStatus = () => {
        const message = CONNECTION_STATUS_MESSAGES[connectionState];
        return message && formatMessage(message);
    };

    const muteStatus = () => {
        if (hideMuteState || hideOverlays) {
            return null;
        }
        return isMuted ? formatMessage({defaultMessage: 'muted'}) : formatMessage({defaultMessage: 'unmuted'});
    };

    const statuses = [
        cameraStatus(),
        connectionStatus(),
        muteStatus(),
        !hideOverlays && isSharingScreen ? formatMessage({defaultMessage: 'sharing screen'}) : null,
        !hideOverlays && isHandRaised ? formatMessage({defaultMessage: 'hand raised'}) : null,
    ].filter(Boolean);
    const ariaLabel = formatMessage({defaultMessage: '{name}: {statuses}'}, {name, statuses: statuses.join(', ')});

    const statusText = () => {
        const message = STATUS_TEXT_MESSAGES[tileState];
        if (size === 'small' || !message) {
            return null;
        }
        return formatMessage(message);
    };

    const pictureURL = avatarURL ?? Client4.getProfilePictureUrl(session.user_id, profile?.last_picture_update ?? 0);

    const showSpinner = tileState === 'loading' || tileState === 'reconnecting';
    const status = statusText();
    const MuteIcon = isMuted ? MutedIcon : UnmutedIcon;
    const showMuteIcon = !hideOverlays && !hideMuteState;
    const showScreenIcon = !hideOverlays && isSharingScreen;
    const showName = !hideOverlays && !hideName;
    const showSpeaking = !hideOverlays && isSpeaking;

    const showLabel = showMuteIcon || showScreenIcon || showName;

    return (
        <div
            className={classNames('VideoTile', `VideoTile--${size}`, `VideoTile--${tileState}`, {
                'VideoTile--speaking': showSpeaking,
                'VideoTile--fitContain': fitContain,
            }, className)}
            ref={tileRef}
            role='img'
            aria-label={ariaLabel}
            data-testid='video-tile'
            data-state={tileState}
        >
            {showVideo && (
                <div
                    ref={videoWrapperRef}
                    className={classNames('VideoTile__video', {
                        'VideoTile__video--visible': hasFrames,
                        'VideoTile__video--mirrored': isMirrored,
                    })}
                >
                    <VideoTrackPlayer
                        track={track}
                        onPlaying={handleVideoPlaying}
                        onDimensions={handleVideoDimensions}
                        muted={true}
                        playsInline={true}
                    />
                </div>
            )}

            {!hasFrames && pictureURL && (
                <div className='VideoTile__avatar'>
                    <Avatar
                        size={AVATAR_SIZE_PX[size]}
                        fontSize={AVATAR_FONT_SIZE_PX[size]}
                        border={false}
                        url={pictureURL}
                        username={profile?.username}
                    />
                </div>
            )}

            {showSpinner && (
                <div className='VideoTile__status'>
                    <span className='VideoTile__spinner'/>
                    {status && <span className='VideoTile__statusText'>{status}</span>}
                </div>
            )}

            {!hideOverlays && !isSelf && reaction && (
                <TileReaction
                    key={reaction.timestamp}
                    emoji={reaction.emoji}
                    sizePx={REACTION_EMOJI_SIZE_PX[size]}
                />
            )}

            {/* Top-right corner: status badges in a row, the connection first, then a raised hand. */}
            {!hideOverlays && (connectionState === 'poor' || isHandRaised) && (
                <div className='VideoTile__corner'>
                    {connectionState === 'poor' && (
                        <>
                            <div
                                ref={poorBadgeRef}
                                className='VideoTile__badge VideoTile__badge--warning'
                                data-testid='video-tile-poor-connection'
                                onMouseEnter={() => setShowPoorTooltip(true)}
                                onMouseLeave={() => setShowPoorTooltip(false)}
                            >
                                <i className='icon icon-alert-outline'/>
                            </div>
                            <Overlay
                                target={poorBadgeRef.current as HTMLDivElement}
                                show={showPoorTooltip}
                                placement='top'
                            >
                                <Tooltip id={`video-tile-poor-connection-${session.session_id}`}>
                                    {formatMessage({defaultMessage: 'Poor connection'})}
                                </Tooltip>
                            </Overlay>
                        </>
                    )}
                    {isHandRaised && (
                        <span
                            className='VideoTile__badge VideoTile__badge--hand'
                            title={formatMessage({defaultMessage: 'Hand raised'})}
                            data-testid='video-tile-hand-raised'
                        >
                            <HandRightIcon/>
                        </span>
                    )}
                </div>
            )}

            {showLabel && (
                <div className='VideoTile__label'>
                    {showMuteIcon && (
                        <MuteIcon
                            className={classNames('VideoTile__muteIcon', {'VideoTile__muteIcon--muted': isMuted})}
                            data-testid={isMuted ? 'video-tile-muted' : 'video-tile-unmuted'}
                        />
                    )}
                    {showName && <span className='VideoTile__name'>{name}</span>}
                    {showName && isHost && <HostBadge data-testid='host-badge'/>}
                    {showScreenIcon && (
                        <ScreenIcon
                            className='VideoTile__screenIcon'
                            data-testid='video-tile-sharing-screen'
                        />
                    )}
                </div>
            )}
        </div>
    );
}
