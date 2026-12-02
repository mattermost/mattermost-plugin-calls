// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './dm_video_stage.scss';

import {UserSessionState} from '@mattermost/calls-common/lib/types';
import {GlobalState} from '@mattermost/types/store';
import classNames from 'classnames';
import {getUser} from 'mattermost-redux/selectors/entities/users';
import {domAnimation, LazyMotion, m, useMotionValue} from 'motion/react';
import React, {useEffect, useId, useLayoutEffect, useRef, useState} from 'react';
import {useIntl} from 'react-intl';
import {useSelector} from 'react-redux';
import {CameraState, type ScreenSharingSession} from 'src/clients/call/types';
import ScreenSharePlayer from 'src/components/screen_share_player';
import {useDMCallingState} from 'src/components/use_dm_calling_state';
import {useScreenShareTrack} from 'src/components/use_screen_share_track';
import VideoTile from 'src/components/video_tile';
import VideoTileView, {AVATAR_SIZE_PX, type VideoTileSize} from 'src/components/video_tile/video_tile';
import {sessionsInCurrentCallMap} from 'src/state/session/selectors';
import {getUserDisplayName} from 'src/utils';

import {AvatarMorphLayer, useMorphTile} from './avatar_morph';
import FilmstripPagerButtons from './filmstrip_pager';
import ReactionBurst from './reaction_burst';
import SelfView from './self_view/self_view';
import type {Size} from './self_view/self_view_position';
import {CallView, getStageArrangement, StageArrangement} from './stage_layout';
import {arrangementKey, moveRectValues, StageRect, stageRects} from './stage_motion';
import {TileMenuConfig, useTileMenu} from './tile_menu';

type Props = {
    selfSessionID: string;
    otherSessionID?: string;
    view?: CallView;
};

const noop = () => undefined;

// A 1:1 call offers no pin and no host controls, so its tiles have no menu.
const DM_TILE_MENU: TileMenuConfig = {
    canPin: false,
    canMuteOthers: false,
    isPinned: false,
    onPin: noop,
    onUnpin: noop,
};

export default function DMVideoStage({selfSessionID, otherSessionID, view = 'speaker'}: Props) {
    const share = useScreenShareTrack();

    const arrangement = getStageArrangement({
        view,
        pinnedSessionID: null,
        selfSessionID,
        otherSessionID,
        sharing: Boolean(share),
    });

    return (
        <ArrangedStage
            arrangement={arrangement}
            share={share}
            selfSessionID={selfSessionID}
            otherSessionID={otherSessionID}
            menu={DM_TILE_MENU}
        />
    );
}

type PersonTileProps = {
    sessionID: string;
    isSelf?: boolean;
    size: VideoTileSize;
    menu: TileMenuConfig;
    isSharingScreen?: boolean;
    className?: string;
    tileClassName?: string;
};

function PersonTile({sessionID, isSelf = false, size, menu, isSharingScreen, className, tileClassName}: PersonTileProps) {
    const frameRef = useRef<HTMLDivElement>(null);
    const userID = useSelector((state: GlobalState) => sessionsInCurrentCallMap(state)?.[sessionID]?.user_id);
    const morph = useMorphTile(userID, AVATAR_SIZE_PX[size]);
    const tileMenu = useTileMenu({
        sessionID,
        isSelf,
        ...menu,
        contextFocusRef: frameRef,
    });

    return (
        <div
            ref={frameRef}
            className={classNames('StageTile', className)}
            style={morph.style}
            tabIndex={-1}
            onContextMenu={tileMenu.onContextMenu}
            {...morph.attrs}
        >
            <VideoTile
                sessionID={sessionID}
                size={size}
                isSelf={isSelf}
                isPinned={menu.isPinned}
                isSharingScreen={isSharingScreen}
                className={tileClassName}
            />
            {tileMenu.menu}
        </div>
    );
}

type CalleeTileProps = {
    size: VideoTileSize;
    className?: string;
    tileClassName?: string;
};

// The person being called hasn't joined, so their tile is drawn from their profile, camera off.
function CalleeTile({size, className, tileClassName}: CalleeTileProps) {
    const {dmCalleeID, dmCallee} = useDMCallingState();
    const morph = useMorphTile(dmCalleeID, AVATAR_SIZE_PX[size]);
    if (!dmCalleeID) {
        return null;
    }

    const session: UserSessionState = {session_id: `calling-${dmCalleeID}`, user_id: dmCalleeID, unmuted: false, raised_hand: 0};
    return (
        <div
            className={classNames('StageTile', className)}
            style={morph.style}
            data-testid='calls-dm-video-stage-ringing'
            {...morph.attrs}
        >
            <VideoTileView
                session={session}
                profile={dmCallee}
                track={null}
                cameraState={CameraState.Off}
                connectionState='good'
                size={size}
                hideMuteState={true}
                className={classNames('DMVideoStage__callee', tileClassName)}
            />
        </div>
    );
}

type SharePanelProps = {
    share: ScreenSharingSession;
    rect: StageRect | null;
    layoutKey: string;
};

function SharePanel({share, rect, layoutKey}: SharePanelProps) {
    const {formatMessage} = useIntl();
    const labelID = useId();
    const presenter = useSelector((state: GlobalState) => getUser(state, share.userID));

    const x = useMotionValue(0);
    const y = useMotionValue(0);
    const width = useMotionValue(0);
    const height = useMotionValue(0);
    const positionedRef = useRef(false);
    const prevKeyRef = useRef(layoutKey);

    useLayoutEffect(() => {
        if (!rect) {
            prevKeyRef.current = layoutKey;
            return;
        }
        const layoutChanged = positionedRef.current && prevKeyRef.current !== layoutKey;
        prevKeyRef.current = layoutKey;

        const animating = x.isAnimating() || y.isAnimating() || width.isAnimating() || height.isAnimating();
        const shouldAnimate = layoutChanged || (positionedRef.current && animating);
        moveRectValues({x, y, width, height}, rect, shouldAnimate);
        positionedRef.current = true;
    }, [rect?.x, rect?.y, rect?.width, rect?.height, layoutKey]);

    useEffect(() => () => {
        x.stop();
        y.stop();
        width.stop();
        height.stop();
    }, []);

    let presentingText = formatMessage({defaultMessage: 'You are presenting'});
    if (!share.isLocal) {
        presentingText = formatMessage({defaultMessage: '{name} is presenting'}, {name: getUserDisplayName(presenter)});
    }

    return (
        <m.div
            className='DMVideoStage__share'
            style={rect ? {x, y, width, height} : undefined}
            role='region'
            aria-labelledby={labelID}
            data-testid='calls-dm-video-stage-share'
        >
            <ScreenSharePlayer
                track={share.track}
                className='DMVideoStage__screen'
                autoPlay={true}
                muted={true}
            />
            <span
                id={labelID}
                className='DMVideoStage__presenting'
                data-testid='calls-dm-video-stage-presenting'
            >
                {presentingText}
            </span>
        </m.div>
    );
}

type ArrangedStageProps = {
    arrangement: StageArrangement;
    share: ScreenSharingSession | null;
    selfSessionID: string;
    otherSessionID?: string;
    menu: TileMenuConfig;
};

const placeClass = (place?: 'featured' | 'column') => {
    if (place === 'featured') {
        return 'DMVideoStage__featured';
    }
    if (place === 'column') {
        return 'DMVideoStage__column';
    }
    return undefined;
};

// Both people stay mounted in fixed DOM order across pip, side, grid, and screen share so
// neither <video> detaches or moves in the tree, while Motion glides their boxes between views.
function ArrangedStage({arrangement, share, selfSessionID, otherSessionID, menu}: ArrangedStageProps) {
    const {formatMessage} = useIntl();
    const {isDMCalling, dmCalleeID} = useDMCallingState();
    const sessions = useSelector(sessionsInCurrentCallMap);
    const stageRef = useRef<HTMLDivElement | null>(null);
    const [stageSize, setStageSize] = useState<Size | null>(null);

    const otherX = useMotionValue(0);
    const otherY = useMotionValue(0);
    const otherWidth = useMotionValue(0);
    const otherHeight = useMotionValue(0);
    const otherPositionedRef = useRef(false);
    const [page, setPage] = useState(0);

    useLayoutEffect(() => {
        const el = stageRef.current;
        if (!el) {
            return undefined;
        }
        const measure = () => {
            const width = el.clientWidth;
            const height = el.clientHeight;
            if (width <= 0 || height <= 0) {
                return;
            }
            setStageSize((prev) => (prev && prev.width === width && prev.height === height ? prev : {width, height}));
        };
        measure();
        if (typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    const hasOther = Boolean(otherSessionID || (!share && isDMCalling));
    const rects = stageSize ? stageRects(stageSize, arrangement, hasOther, page) : null;
    const pager = rects?.pager ?? null;

    // A page flip is its own layout, so the tiles glide to their new places.
    const key = pager ? `${arrangementKey(arrangement)}:page${pager.page}` : arrangementKey(arrangement);
    const prevKeyRef = useRef(key);

    useEffect(() => {
        if (!pager && page !== 0) {
            setPage(0);
        }
    }, [pager, page]);

    useLayoutEffect(() => {
        if (!rects) {
            prevKeyRef.current = key;
            return;
        }
        const layoutChanged = otherPositionedRef.current && prevKeyRef.current !== key;
        prevKeyRef.current = key;

        const animating = otherX.isAnimating() || otherY.isAnimating() || otherWidth.isAnimating() || otherHeight.isAnimating();
        const shouldAnimate = layoutChanged || (otherPositionedRef.current && animating);
        moveRectValues({x: otherX, y: otherY, width: otherWidth, height: otherHeight}, rects.other, shouldAnimate);
        otherPositionedRef.current = true;
    }, [rects?.other.x, rects?.other.y, rects?.other.width, rects?.other.height, key]);

    useEffect(() => () => {
        otherX.stop();
        otherY.stop();
        otherWidth.stop();
        otherHeight.stop();
    }, []);

    let otherSize: VideoTileSize = 'stage';
    let selfSize: VideoTileSize = 'small';
    let otherPlace: 'featured' | 'column' | undefined;
    let selfPlace: 'featured' | 'column' | undefined;

    if (arrangement.kind === 'grid') {
        otherSize = 'large';
        selfSize = 'large';
    } else if (arrangement.kind === 'side') {
        const otherFeatured = arrangement.featured === 'other';
        otherSize = otherFeatured ? 'stage' : 'large';
        selfSize = otherFeatured ? 'large' : 'stage';
        otherPlace = otherFeatured ? 'featured' : 'column';
        selfPlace = otherFeatured ? 'column' : 'featured';
    } else if (arrangement.kind === 'share') {
        const shareTileSize: VideoTileSize = arrangement.largeTiles ? 'large' : 'small';
        otherSize = shareTileSize;
        selfSize = shareTileSize;
    }

    const otherIsSharing = Boolean(share && !share.isLocal && otherSessionID && share.sessionID === otherSessionID);
    const selfIsSharing = Boolean(share && (share.isLocal || share.sessionID === selfSessionID));

    let otherContent: React.ReactNode = null;
    if (otherSessionID) {
        otherContent = (
            <PersonTile
                sessionID={otherSessionID}
                size={otherSize}
                menu={menu}
                isSharingScreen={otherIsSharing}
                className={classNames({
                    'StageTile--fill': otherSize === 'stage',
                    'StageTile--pip': arrangement.kind === 'pip',
                })}
                tileClassName={arrangement.kind === 'pip' ? 'DMVideoStage__remote' : undefined}
            />
        );
    } else if (!share && isDMCalling) {
        otherContent = (
            <CalleeTile
                size={otherSize}
                className={classNames({
                    'StageTile--fill': otherSize === 'stage',
                    'StageTile--pip': arrangement.kind === 'pip',
                })}
                tileClassName={arrangement.kind === 'pip' ? 'DMVideoStage__remote' : undefined}
            />
        );
    }

    const otherUserID = otherSessionID ? sessions?.[otherSessionID]?.user_id : dmCalleeID;
    const morphUserIDs = [otherContent ? otherUserID : undefined, sessions?.[selfSessionID]?.user_id].filter((id): id is string => Boolean(id));

    const otherOffPage = Boolean(pager && !pager.onPage.includes('other'));
    const selfOffPage = Boolean(pager && !pager.onPage.includes('self'));

    let shareTilesAttr: 'large' | 'small' | undefined;
    if (arrangement.kind === 'share') {
        shareTilesAttr = arrangement.largeTiles ? 'large' : 'small';
    }

    return (
        <LazyMotion
            features={domAnimation}
            strict={true}
        >
            <div
                ref={stageRef}
                className={classNames('DMVideoStage', {
                    'DMVideoStage--side': arrangement.kind === 'side',
                    'DMVideoStage--grid': arrangement.kind === 'grid',
                    'DMVideoStage--sharing': arrangement.kind === 'share',
                    'DMVideoStage--share-top': arrangement.kind === 'share' && arrangement.filmstrip === 'top',
                    'DMVideoStage--share-side': arrangement.kind === 'share' && arrangement.filmstrip === 'side',
                    'DMVideoStage--share-grid': arrangement.kind === 'share' && arrangement.largeTiles,
                    'DMVideoStage--measured': Boolean(stageSize),
                })}
                data-testid='calls-dm-video-stage'
                data-arrangement={arrangement.kind}
                data-share-filmstrip={arrangement.kind === 'share' ? arrangement.filmstrip : undefined}
                data-share-tiles={shareTilesAttr}
                role='region'
                aria-label={formatMessage({defaultMessage: 'Call stage'})}
            >
                <AvatarMorphLayer
                    userIDs={morphUserIDs}
                    ready={Boolean(stageSize)}
                    stageRef={stageRef}
                >
                    <m.div
                        className={classNames('DMVideoStage__tile', {
                            'DMVideoStage__slot--fill': otherSize === 'stage',
                            'DMVideoStage__tile--empty': !otherContent,
                            'DMVideoStage__tile--offPage': otherOffPage,
                        }, stageSize ? undefined : placeClass(otherPlace))}
                        style={rects ? {x: otherX, y: otherY, width: otherWidth, height: otherHeight} : undefined}
                        aria-hidden={otherOffPage || undefined}
                        data-testid='calls-stage-other-slot'
                        data-place={otherPlace}
                    >
                        {otherContent}
                    </m.div>
                    <SelfView
                        sessionID={selfSessionID}
                        isPinned={menu.isPinned}
                        isSharingScreen={selfIsSharing}
                        menu={menu}
                        docked={arrangement.kind !== 'pip'}
                        size={selfSize}
                        stageSize={stageSize}
                        dockRect={rects?.self ?? null}
                        layoutKey={key}
                        offPage={selfOffPage}
                        className={stageSize ? undefined : placeClass(selfPlace)}
                    />
                    {share && arrangement.kind === 'share' &&
                    <SharePanel
                        share={share}
                        rect={rects?.share ?? null}
                        layoutKey={key}
                    />
                    }
                    <ReactionBurst
                        sessionIDs={otherSessionID ? [otherSessionID, selfSessionID] : [selfSessionID]}
                        stageHeight={stageSize?.height}
                    />
                    {pager && arrangement.kind === 'share' &&
                    <FilmstripPagerButtons
                        pager={pager}
                        vertical={arrangement.filmstrip === 'side'}
                        onPageChange={setPage}
                    />
                    }
                </AvatarMorphLayer>
            </div>
        </LazyMotion>
    );
}
