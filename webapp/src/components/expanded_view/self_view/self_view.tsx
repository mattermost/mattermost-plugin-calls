// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './self_view.scss';

import EyeOutlineIcon from '@mattermost/compass-icons/components/eye-outline';
import {Button} from '@mattermost/compass-ui/components/button';
import {Icon} from '@mattermost/compass-ui/components/icon';
import classNames from 'classnames';
import {domAnimation, LazyMotion, m} from 'motion/react';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {defineMessage, MessageDescriptor, useIntl} from 'react-intl';
import {useSelector} from 'react-redux';
import VideoTile from 'src/components/video_tile';
import {AVATAR_SIZE_PX, type VideoTileSize} from 'src/components/video_tile/video_tile';
import {sessionsInCurrentCallMap} from 'src/state/session/selectors';
import type {SelfViewCorner} from 'src/types/types';

import {useMorphTile} from '../avatar_morph';
import type {StageRect} from '../stage_motion';
import {TileMenuConfig, useTileMenu} from '../tile_menu';
import SelfViewMenu from './self_view_menu';
import {readSelfViewState, Size, writeSelfViewState} from './self_view_position';
import {useSelfViewPosition} from './use_self_view_position';

const MOVED_ANNOUNCEMENTS: Record<SelfViewCorner, MessageDescriptor> = {
    'top-left': defineMessage({defaultMessage: 'Self view moved to top left'}),
    'top-right': defineMessage({defaultMessage: 'Self view moved to top right'}),
    'bottom-left': defineMessage({defaultMessage: 'Self view moved to bottom left'}),
    'bottom-right': defineMessage({defaultMessage: 'Self view moved to bottom right'}),
};

const TILE_LABELS: Record<SelfViewCorner, MessageDescriptor> = {
    'top-left': defineMessage({defaultMessage: 'Self view, top left. Drag or use the arrow keys to move it.'}),
    'top-right': defineMessage({defaultMessage: 'Self view, top right. Drag or use the arrow keys to move it.'}),
    'bottom-left': defineMessage({defaultMessage: 'Self view, bottom left. Drag or use the arrow keys to move it.'}),
    'bottom-right': defineMessage({defaultMessage: 'Self view, bottom right. Drag or use the arrow keys to move it.'}),
};

type Props = {
    sessionID: string;
    isPinned?: boolean;
    isSharingScreen?: boolean;
    menu?: TileMenuConfig;
    docked?: boolean;
    size?: VideoTileSize;
    stageSize?: Size | null;
    dockRect?: StageRect | null;
    layoutKey?: string;

    // Docked in a paged filmstrip, but not on the page being shown.
    offPage?: boolean;
    className?: string;
};

const noop = () => undefined;

export default function SelfView({
    sessionID,
    isPinned = false,
    isSharingScreen = false,
    menu,
    docked = false,
    size = 'small',
    stageSize = null,
    dockRect = null,
    layoutKey,
    offPage = false,
    className,
}: Props) {
    const {formatMessage} = useIntl();
    const [initialState] = useState(readSelfViewState);
    const [hidden, setHidden] = useState(initialState.hidden);
    const [announcement, setAnnouncement] = useState('');
    const [optionsOpen, setOptionsOpen] = useState(false);
    const [openedByContext, setOpenedByContext] = useState(false);
    const focusRef = useRef<HTMLDivElement | null>(null);
    const showHiddenChip = !docked && hidden;
    const tileSize = docked ? size : 'small';
    const userID = useSelector(sessionsInCurrentCallMap)?.[sessionID]?.user_id;
    const morph = useMorphTile(userID, AVATAR_SIZE_PX[tileSize]);

    const tileMenu = useTileMenu({
        sessionID,
        isSelf: true,
        canPin: docked && Boolean(menu?.canPin),
        canMuteOthers: menu?.canMuteOthers ?? false,
        callID: menu?.callID,
        isPinned: menu?.isPinned ?? false,
        onPin: menu?.onPin ?? noop,
        onUnpin: menu?.onUnpin ?? noop,
        contextFocusRef: focusRef,
    });

    const {corner, dragging, containerRef, setTileElement, tileStyle, moveTo, tileHandlers} = useSelfViewPosition({
        initialCorner: initialState.corner,
        onCornerChange: (next) => {
            writeSelfViewState({corner: next});
            setAnnouncement(formatMessage(MOVED_ANNOUNCEMENTS[next]));
        },
        stageSize,
        dockRect: docked ? dockRect : null,
        layoutKey,
    });

    // Keep the callback ref stable so re-renders do not reset the tile's animated position.
    const setTileRef = useCallback((el: HTMLDivElement | null) => {
        focusRef.current = el;
        setTileElement(el);
    }, [setTileElement]);

    const setHiddenAndSave = (next: boolean) => {
        setHidden(next);
        writeSelfViewState({hidden: next});
        setAnnouncement(next ? formatMessage({defaultMessage: 'Self view hidden'}) : formatMessage({defaultMessage: 'Self view shown'}));
    };

    const onContextMenu = (e: React.MouseEvent) => {
        if (docked) {
            tileMenu.onContextMenu(e);
            return;
        }
        if (e.target instanceof Element && e.target.closest('button, [role="menu"]')) {
            return;
        }
        e.preventDefault();
        setOpenedByContext(true);
        setOptionsOpen(true);
    };

    const onOptionsOpenChange = (next: boolean) => {
        setOptionsOpen(next);
        if (!next) {
            setOpenedByContext(false);
        }
    };

    useEffect(() => {
        if (docked) {
            setOptionsOpen(false);
            setOpenedByContext(false);
        }
    }, [docked]);

    return (
        <div
            ref={containerRef}
            className={classNames('SelfView', {
                'SelfView--docked': docked,
                'SelfView--measured': Boolean(stageSize),
            }, className)}
            data-testid='calls-self-view'
        >
            {showHiddenChip ? (
                <div className={classNames('SelfView__chip', `SelfView__chip--${corner}`)}>
                    <Button
                        id='calls-self-view-show'
                        emphasis='tertiary'
                        appearance='inverted'
                        size='small'
                        leadingIcon={<Icon glyph={<EyeOutlineIcon/>}/>}
                        onClick={() => setHiddenAndSave(false)}
                    >
                        {formatMessage({defaultMessage: 'Show self view'})}
                    </Button>
                </div>
            ) : (
                <LazyMotion
                    features={domAnimation}
                    strict={true}
                >
                    <m.div
                        ref={setTileRef}
                        className={classNames(
                            docked ? 'StageTile' : 'SelfView__tile',
                            {
                                'SelfView__tile--dragging': !docked && dragging,
                                SelfView__dockedTile: docked,
                                'StageTile--fill': docked && size === 'stage',
                                'StageTile--offPage': docked && offPage,
                            },
                        )}
                        style={morph.style ? {...tileStyle, ...morph.style} : tileStyle}
                        aria-hidden={(docked && offPage) || undefined}
                        {...morph.attrs}
                        data-testid={docked ? 'calls-stage-self-tile' : 'calls-self-view-tile'}
                        data-corner={docked ? undefined : corner}
                        role={docked ? undefined : 'group'}
                        tabIndex={docked ? -1 : 0}
                        aria-label={docked ? undefined : formatMessage(TILE_LABELS[corner])}
                        {...(docked ? {} : tileHandlers)}
                        onContextMenu={onContextMenu}
                    >
                        <VideoTile
                            sessionID={sessionID}
                            size={tileSize}
                            isSelf={true}
                            isPinned={isPinned}
                            isSharingScreen={isSharingScreen}
                        />
                        {docked ? (
                            tileMenu.menu
                        ) : (
                            <div className='SelfView__menuAnchor'>
                                <SelfViewMenu
                                    corner={corner}
                                    onMove={moveTo}
                                    onHide={() => setHiddenAndSave(true)}
                                    open={optionsOpen}
                                    onOpenChange={onOptionsOpenChange}
                                    focusOnCloseRef={openedByContext ? focusRef : undefined}
                                />
                            </div>
                        )}
                    </m.div>
                </LazyMotion>
            )}
            <div
                className='SelfView__announcer'
                role='status'
                aria-live='polite'
            >
                {announcement}
            </div>
        </div>
    );
}
