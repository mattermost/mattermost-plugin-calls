// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './self_view.scss';

import EyeOutlineIcon from '@mattermost/compass-icons/components/eye-outline';
import {Button} from '@mattermost/compass-ui/components/button';
import {Icon} from '@mattermost/compass-ui/components/icon';
import classNames from 'classnames';
import {domMax, LazyMotion, m} from 'motion/react';
import React, {useRef, useState} from 'react';
import {defineMessage, MessageDescriptor, useIntl} from 'react-intl';
import VideoTile from 'src/components/video_tile';
import type {SelfViewCorner} from 'src/types/types';

import {stageLayoutTransition} from '../stage_motion';
import {TileMenuConfig, useTileMenu} from '../tile_menu';
import SelfViewMenu from './self_view_menu';
import {readSelfViewState, writeSelfViewState} from './self_view_position';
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
    menu?: TileMenuConfig;

    // Shared with the in-flow tile, so this view glides into the column or grid.
    layoutId?: string;
};

const noop = () => undefined;

export default function SelfView({sessionID, isPinned = false, menu, layoutId}: Props) {
    const {formatMessage} = useIntl();
    const [initialState] = useState(readSelfViewState);
    const [hidden, setHidden] = useState(initialState.hidden);
    const [announcement, setAnnouncement] = useState('');
    const focusRef = useRef<HTMLDivElement | null>(null);
    const tileMenu = useTileMenu({
        sessionID,
        isSelf: true,
        canPin: menu?.canPin ?? false,
        canMuteOthers: menu?.canMuteOthers ?? false,
        callID: menu?.callID,
        isPinned: menu?.isPinned ?? false,
        onPin: menu?.onPin ?? noop,
        onUnpin: menu?.onUnpin ?? noop,
        inline: true,
        contextFocusRef: focusRef,
    });

    const {corner, dragging, containerRef, setTileElement, tileStyle, moveTo, tileHandlers} = useSelfViewPosition({
        initialCorner: initialState.corner,
        onCornerChange: (next) => {
            writeSelfViewState({corner: next});
            setAnnouncement(formatMessage(MOVED_ANNOUNCEMENTS[next]));
        },
    });

    const setHiddenAndSave = (next: boolean) => {
        setHidden(next);
        writeSelfViewState({hidden: next});
        setAnnouncement(next ? formatMessage({defaultMessage: 'Self view hidden'}) : formatMessage({defaultMessage: 'Self view shown'}));
    };

    return (
        <div
            ref={containerRef}
            className='SelfView'
            data-testid='calls-self-view'
        >
            {hidden ? (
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
                    features={domMax}
                    strict={true}
                >
                    <m.div
                        ref={(el) => {
                            focusRef.current = el;
                            setTileElement(el);
                        }}
                        layout={Boolean(layoutId) && !dragging}
                        layoutId={layoutId}
                        transition={stageLayoutTransition()}
                        className={classNames('SelfView__tile', {'SelfView__tile--dragging': dragging})}
                        style={tileStyle}
                        data-testid='calls-self-view-tile'
                        data-corner={corner}
                        role='group'
                        tabIndex={0}
                        aria-label={formatMessage(TILE_LABELS[corner])}
                        {...tileHandlers}
                        onContextMenu={tileMenu.onContextMenu}
                    >
                        <m.div
                            layout={Boolean(layoutId) && !dragging}
                            className='SelfView__layoutContent'
                            transition={stageLayoutTransition()}
                        >
                            <VideoTile
                                sessionID={sessionID}
                                size='small'
                                isSelf={true}
                                isPinned={isPinned}
                            />
                            <div className='SelfView__menuAnchor'>
                                {tileMenu.menu}
                                <SelfViewMenu
                                    corner={corner}
                                    onMove={moveTo}
                                    onHide={() => setHiddenAndSave(true)}
                                />
                            </div>
                        </m.div>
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
