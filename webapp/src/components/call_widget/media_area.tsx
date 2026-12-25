// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './media_area.scss';

import classNames from 'classnames';
import {AnimatePresence, domAnimation, LazyMotion, m, type Transition, useIsPresent} from 'motion/react';
import React, {useId} from 'react';
import {useIntl} from 'react-intl';
import type {ScreenSharingSession} from 'src/clients/call/types';
import {useFeaturedSession, useStableOrder} from 'src/components/expanded_view/group_stage_order';
import ScreenSharePlayer from 'src/components/screen_share_player';
import {getOwnPresentingText} from 'src/components/share_surface_text';
import {useScreenShareTrack} from 'src/components/use_screen_share_track';
import VideoTile from 'src/components/video_tile';
import {untranslatable} from 'src/utils';

export type CameraSessions = {
    otherSessionID?: string;
    selfSessionID?: string;
};

// A group or channel call shows the featured person from everyone in it.
export type GroupCameraSessions = {
    sessionIDs: string[];
    selfSessionID: string;
};

type Props = {
    shareAllowed: boolean;

    // Shown on someone else's share once their profile is known.
    presenterName?: string;
    onStopSharing: () => void;

    // Null when no camera is on, or the call has no camera video.
    cameras: CameraSessions | GroupCameraSessions | null;
};

type ContentByKind = {
    share: {share: ScreenSharingSession; presenterName?: string};
    cameras: {cameras: CameraSessions | GroupCameraSessions};
};

type Content<K extends keyof ContentByKind = keyof ContentByKind> = {[P in K]: {kind: P} & ContentByKind[P]}[K];

type ContentRenderers = {[K in keyof ContentByKind]: (content: Content<K>) => React.ReactNode};

// A screen share takes the area over from cameras, and the area only shows when there is something to show.
const getContent = (share: ScreenSharingSession | null, shareAllowed: boolean, presenterName: string | undefined, cameras: CameraSessions | GroupCameraSessions | null): Content | null => {
    if (share && shareAllowed) {
        return {kind: 'share', share, presenterName};
    }
    return cameras ? {kind: 'cameras', cameras} : null;
};

const EXPAND_TRANSITION: Transition = {duration: 0.3, ease: 'easeInOut'};

// Read on each render rather than through useReducedMotion, which caches the first answer for the page.
const prefersReducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

export const getExpandTransition = (): Transition => (prefersReducedMotion() ? {duration: 0} : EXPAND_TRANSITION);

export default function MediaArea({shareAllowed, presenterName, onStopSharing, cameras}: Props) {
    const content = getContent(useScreenShareTrack(), shareAllowed, presenterName, cameras);

    // Keyed, so switching between cameras and a share keeps the same area instead of collapsing it.
    return (
        <LazyMotion
            features={domAnimation}
            strict={true}
        >
            <AnimatePresence>
                {content &&
                    <ExpandingArea
                        key='media-area'
                        content={content}
                        onStopSharing={onStopSharing}
                    />
                }
            </AnimatePresence>
        </LazyMotion>
    );
}

type ExpandingAreaProps = {
    content: Content;
    onStopSharing: () => void;
};

// While collapsing it keeps showing the last content, which is stale, so it is hidden from input.
function ExpandingArea({content, onStopSharing}: ExpandingAreaProps) {
    const isPresent = useIsPresent();

    const renderers: ContentRenderers = {
        share: (shown) => (
            <ScreenShare
                share={shown.share}
                presenterName={shown.presenterName}
                onStopSharing={onStopSharing}
            />
        ),
        cameras: (shown) => ('sessionIDs' in shown.cameras ? <GroupCameraTiles {...shown.cameras}/> : <CameraTiles {...shown.cameras}/>),
    };
    const renderContent = <K extends keyof ContentByKind>(shown: Content<K>) => renderers[shown.kind](shown);

    return (
        <m.div
            className={classNames('CallWidgetMediaArea__expander', {
                'CallWidgetMediaArea__expander--closing': !isPresent,
            })}
            aria-hidden={!isPresent}
            initial={{height: 0}}
            animate={{height: 'auto'}}
            exit={{height: 0}}
            transition={getExpandTransition()}
        >
            <div
                className='CallWidgetMediaArea'
                data-testid='calls-widget-media-area'
            >
                {renderContent(content)}
            </div>
        </m.div>
    );
}

type ScreenShareProps = {
    share: ScreenSharingSession;
    presenterName?: string;
    onStopSharing: () => void;
};

function ScreenShare({share, presenterName, onStopSharing}: ScreenShareProps) {
    const {formatMessage} = useIntl();
    const labelID = useId();

    let presentingText: string | undefined;
    if (share.isLocal) {
        presentingText = getOwnPresentingText(share.track, formatMessage);
    } else if (presenterName) {
        presentingText = formatMessage({defaultMessage: '{name} is presenting'}, {name: presenterName});
    }

    return (
        <div
            className='CallWidgetMediaArea__share'
            role='group'
            aria-labelledby={presentingText ? labelID : undefined}
        >
            <ScreenSharePlayer
                track={share.track}
                className='CallWidgetMediaArea__screen'
                autoPlay={true}
                muted={true}
            />
            {presentingText &&
                <PresentingBar
                    textID={labelID}
                    text={presentingText}
                    onStop={share.isLocal ? onStopSharing : undefined}
                />
            }
        </div>
    );
}

type PresentingBarProps = {
    textID: string;
    text: string;

    // Only your own share has the live dot and can be stopped from here.
    onStop?: () => void;
};

function PresentingBar({textID, text, onStop}: PresentingBarProps) {
    const {formatMessage} = useIntl();

    return (
        <div className='CallWidgetMediaArea__presenting'>
            {onStop && <span className='CallWidgetMediaArea__liveDot'/>}
            <span
                id={textID}
                className='CallWidgetMediaArea__overlayText'
            >
                {text}
            </span>
            {onStop &&
                <button
                    id='calls-widget-stop-screenshare'
                    data-testid='calls-widget-stop-screenshare'
                    type='button'
                    className='CallWidgetMediaArea__stop'
                    onClick={onStop}
                >
                    {formatMessage({defaultMessage: 'Stop'})}
                </button>
            }
        </div>
    );
}

// You stay in the corner and are never featured, so the large tile keeps the last person who spoke.
function GroupCameraTiles({sessionIDs, selfSessionID}: GroupCameraSessions) {
    const {formatMessage} = useIntl();
    const order = useStableOrder(sessionIDs, selfSessionID);
    const featured = useFeaturedSession(order, selfSessionID);
    const otherSessionID = featured === selfSessionID ? undefined : featured ?? undefined;
    const hiddenCount = sessionIDs.filter((id) => id !== selfSessionID && id !== otherSessionID).length;

    return (
        <>
            {hiddenCount > 0 &&
                <span
                    className='CallWidgetMediaArea__hiddenCount'
                    data-testid='calls-widget-hidden-count'
                    role='img'
                    aria-label={formatMessage({defaultMessage: '{count, plural, one {# more person in the call} other {# more people in the call}}'}, {count: hiddenCount})}
                >
                    {untranslatable(`+${hiddenCount}`)}
                </span>
            }
            <CameraTiles
                otherSessionID={otherSessionID}
                selfSessionID={selfSessionID}
                showOtherName={true}
            />
        </>
    );
}

type CameraTilesProps = CameraSessions & {

    // A DM has only one other person, so their name goes without saying.
    showOtherName?: boolean;
};

// Keyed by session, so a different person fades in rather than swapping into the same tile.
function CameraTiles({otherSessionID, selfSessionID, showOtherName = false}: CameraTilesProps) {
    return (
        <>
            {otherSessionID &&
                <VideoTile
                    key={otherSessionID}
                    sessionID={otherSessionID}
                    size='large'
                    hideName={!showOtherName}
                    className='CallWidgetMediaArea__remote'
                />
            }
            {selfSessionID &&
                <VideoTile
                    sessionID={selfSessionID}
                    size={otherSessionID ? 'small' : 'large'}
                    isSelf={true}
                    hideOverlays={true}
                    className={classNames('CallWidgetMediaArea__selfView', {
                        'CallWidgetMediaArea__selfView--alone': !otherSessionID,
                    })}
                />
            }
        </>
    );
}
