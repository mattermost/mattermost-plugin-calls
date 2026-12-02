// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './dm_video_stage.scss';

import {GlobalState} from '@mattermost/types/store';
import classNames from 'classnames';
import {getUser} from 'mattermost-redux/selectors/entities/users';
import {LayoutGroup, motion} from 'motion/react';
import React, {useId, useRef, useState} from 'react';
import {useIntl} from 'react-intl';
import {useSelector} from 'react-redux';
import type {ScreenSharingSession} from 'src/clients/call/types';
import ScreenSharePlayer from 'src/components/screen_share_player';
import {useDMCallingState} from 'src/components/use_dm_calling_state';
import {useScreenShareTrack} from 'src/components/use_screen_share_track';
import VideoTile from 'src/components/video_tile';
import type {VideoTileSize} from 'src/components/video_tile/video_tile';
import {getUserDisplayName} from 'src/utils';

import {TileSize} from './participant_cell';
import {ParticipantTileLoading} from './participant_tile_loading';
import SelfView from './self_view/self_view';
import {CallView, getStageArrangement, isPinOffered, StagePerson} from './stage_layout';
import {stageLayoutTransition, stageTileLayoutId} from './stage_motion';
import {TileMenuConfig, useTileMenu} from './tile_menu';

type Props = {
    selfSessionID: string;
    otherSessionID?: string;
    view?: CallView;
    pinnedSessionID?: string | null;
    onPin?: (sessionID: string) => void;
    onUnpin?: () => void;
    callID?: string;
    canMuteOthers?: boolean;
};

export default function DMVideoStage({
    selfSessionID,
    otherSessionID,
    view = 'speaker',
    pinnedSessionID = null,
    onPin = () => undefined,
    onUnpin = () => undefined,
    callID,
    canMuteOthers = false,
}: Props) {
    const {formatMessage} = useIntl();
    const share = useScreenShareTrack();
    const [announcement, setAnnouncement] = useState('');
    const pinOffered = isPinOffered(view, Boolean(share));

    const pin = (sessionID: string, name: string) => {
        setAnnouncement(formatMessage({defaultMessage: 'Pinned {name}'}, {name}));
        onPin(sessionID);
    };
    const unpin = (name: string) => {
        setAnnouncement(formatMessage({defaultMessage: 'Unpinned {name}'}, {name}));
        onUnpin();
    };

    const menuFor = (sessionID: string): TileMenuConfig => ({
        canPin: pinOffered,
        canMuteOthers,
        callID,
        isPinned: pinOffered && pinnedSessionID === sessionID,
        onPin: pin,
        onUnpin: unpin,
    });

    const arrangement = getStageArrangement({
        view,
        pinnedSessionID,
        selfSessionID,
        otherSessionID,
        sharing: Boolean(share),
    });

    let stage: React.ReactNode = null;
    if (share && arrangement.kind === 'share') {
        stage = (
            <ShareStage
                share={share}
                selfSessionID={selfSessionID}
                otherSessionID={otherSessionID}
                menuFor={menuFor}
            />
        );
    } else if (arrangement.kind === 'pip') {
        stage = (
            <CameraStage
                selfSessionID={selfSessionID}
                otherSessionID={otherSessionID}
                selfMenu={menuFor(selfSessionID)}
                otherMenu={otherSessionID ? menuFor(otherSessionID) : undefined}
            />
        );
    } else if (arrangement.kind === 'side') {
        stage = (
            <SideStage
                featured={arrangement.featured}
                column={arrangement.column}
                selfSessionID={selfSessionID}
                otherSessionID={otherSessionID}
                menuFor={menuFor}
            />
        );
    } else if (arrangement.kind === 'grid') {
        stage = (
            <GridStage
                selfSessionID={selfSessionID}
                otherSessionID={otherSessionID}
                menuFor={menuFor}
            />
        );
    }

    return (
        <>
            <div
                className='DMVideoStage__announcer'
                role='status'
                aria-live='polite'
                data-testid='calls-stage-announcement'
            >
                {announcement}
            </div>
            <LayoutGroup>
                <motion.div
                    layoutRoot={true}
                    className='DMVideoStage__motionRoot'
                >
                    {stage}
                </motion.div>
            </LayoutGroup>
        </>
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
    const tileMenu = useTileMenu({
        sessionID,
        isSelf,
        ...menu,
        contextFocusRef: frameRef,
    });

    const transition = stageLayoutTransition();

    return (
        <motion.div
            ref={frameRef}
            layout={true}
            layoutId={stageTileLayoutId(sessionID)}
            transition={transition}
            className={classNames('StageTile', className)}
            tabIndex={-1}
            onContextMenu={tileMenu.onContextMenu}
        >
            <motion.div
                layout={true}
                className='StageTile__frame'
                transition={transition}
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
            </motion.div>
        </motion.div>
    );
}

function RingingTile() {
    const {dmCalleeID, dmCallee} = useDMCallingState();

    return (
        <ul
            className='DMVideoStage__ringing'
            data-testid='calls-dm-video-stage-ringing'
        >
            <ParticipantTileLoading
                userID={dmCalleeID}
                profile={dmCallee}
                tileSize={TileSize.ExtraLarge}
            />
        </ul>
    );
}

type SlotProps = {
    who: StagePerson;
    size: VideoTileSize;
    selfSessionID: string;
    otherSessionID?: string;
    menuFor: (sessionID: string) => TileMenuConfig;
    className?: string;
    tileClassName?: string;
};

function PersonSlot({who, size, selfSessionID, otherSessionID, menuFor, className, tileClassName}: SlotProps) {
    const {isDMCalling} = useDMCallingState();
    if (who === 'self') {
        return (
            <PersonTile
                sessionID={selfSessionID}
                isSelf={true}
                size={size}
                menu={menuFor(selfSessionID)}
                className={className}
                tileClassName={tileClassName}
            />
        );
    }
    if (otherSessionID) {
        return (
            <PersonTile
                sessionID={otherSessionID}
                size={size}
                menu={menuFor(otherSessionID)}
                className={className}
                tileClassName={tileClassName}
            />
        );
    }
    if (isDMCalling) {
        return <RingingTile/>;
    }
    return null;
}

type CameraStageProps = {
    selfSessionID: string;
    otherSessionID?: string;
    selfMenu: TileMenuConfig;
    otherMenu?: TileMenuConfig;
};

function CameraStage({selfSessionID, otherSessionID, selfMenu, otherMenu}: CameraStageProps) {
    const {formatMessage} = useIntl();
    const {isDMCalling} = useDMCallingState();

    let main: React.ReactNode = null;
    if (otherSessionID && otherMenu) {
        main = (
            <PersonTile
                sessionID={otherSessionID}
                size='stage'
                menu={otherMenu}
                className='StageTile--fill'
                tileClassName='DMVideoStage__remote'
            />
        );
    } else if (isDMCalling) {
        main = <RingingTile/>;
    }

    return (
        <div
            className='DMVideoStage'
            data-testid='calls-dm-video-stage'
            data-arrangement='pip'
            role='region'
            aria-label={formatMessage({defaultMessage: 'Call stage'})}
        >
            {main}
            <SelfView
                sessionID={selfSessionID}
                isPinned={selfMenu.isPinned}
                menu={selfMenu}
                layoutId={stageTileLayoutId(selfSessionID)}
            />
        </div>
    );
}

type SideStageProps = {
    featured: StagePerson;
    column: StagePerson;
    selfSessionID: string;
    otherSessionID?: string;
    menuFor: (sessionID: string) => TileMenuConfig;
};

function SideStage({featured, column, selfSessionID, otherSessionID, menuFor}: SideStageProps) {
    const {formatMessage} = useIntl();

    return (
        <div
            className='DMVideoStage DMVideoStage--side'
            data-testid='calls-dm-video-stage'
            data-arrangement='side'
            role='region'
            aria-label={formatMessage({defaultMessage: 'Call stage'})}
        >
            <div className='DMVideoStage__featured'>
                <PersonSlot
                    who={featured}
                    size='stage'
                    selfSessionID={selfSessionID}
                    otherSessionID={otherSessionID}
                    menuFor={menuFor}
                    className='StageTile--fill'
                />
            </div>
            <div className='DMVideoStage__column'>
                <PersonSlot
                    who={column}
                    size='large'
                    selfSessionID={selfSessionID}
                    otherSessionID={otherSessionID}
                    menuFor={menuFor}
                />
            </div>
        </div>
    );
}

type GridStageProps = {
    selfSessionID: string;
    otherSessionID?: string;
    menuFor: (sessionID: string) => TileMenuConfig;
};

function GridStage({selfSessionID, otherSessionID, menuFor}: GridStageProps) {
    const {formatMessage} = useIntl();

    return (
        <div
            className='DMVideoStage DMVideoStage--grid'
            data-testid='calls-dm-video-stage'
            data-arrangement='grid'
            role='region'
            aria-label={formatMessage({defaultMessage: 'Call stage'})}
        >
            <PersonSlot
                who='other'
                size='large'
                selfSessionID={selfSessionID}
                otherSessionID={otherSessionID}
                menuFor={menuFor}
            />
            <PersonSlot
                who='self'
                size='large'
                selfSessionID={selfSessionID}
                otherSessionID={otherSessionID}
                menuFor={menuFor}
            />
        </div>
    );
}

type ShareStageProps = {
    share: ScreenSharingSession;
    selfSessionID: string;
    otherSessionID?: string;
    menuFor: (sessionID: string) => TileMenuConfig;
};

function ShareStage({share, selfSessionID, otherSessionID, menuFor}: ShareStageProps) {
    const {formatMessage} = useIntl();
    const labelID = useId();
    const presenter = useSelector((state: GlobalState) => getUser(state, share.userID));

    let presentingText = formatMessage({defaultMessage: 'You are presenting'});
    if (!share.isLocal) {
        presentingText = formatMessage({defaultMessage: '{name} is presenting'}, {name: getUserDisplayName(presenter)});
    }

    return (
        <div
            className='DMVideoStage DMVideoStage--sharing'
            data-testid='calls-dm-video-stage'
            data-arrangement='share'
        >
            <div
                className='DMVideoStage__share'
                role='region'
                aria-labelledby={labelID}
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
            </div>
            <ul
                className='DMVideoStage__filmstrip'
                aria-label={formatMessage({defaultMessage: 'People in the call'})}
            >
                {otherSessionID &&
                    <li className='DMVideoStage__filmstripItem'>
                        <PersonTile
                            sessionID={otherSessionID}
                            size='small'
                            menu={menuFor(otherSessionID)}
                            isSharingScreen={!share.isLocal && share.sessionID === otherSessionID}
                        />
                    </li>
                }
                <li className='DMVideoStage__filmstripItem'>
                    <PersonTile
                        sessionID={selfSessionID}
                        isSelf={true}
                        size='small'
                        menu={menuFor(selfSessionID)}
                        isSharingScreen={share.isLocal || share.sessionID === selfSessionID}
                    />
                </li>
            </ul>
        </div>
    );
}
