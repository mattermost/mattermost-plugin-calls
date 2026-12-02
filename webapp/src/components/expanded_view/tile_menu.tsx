// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './tile_menu.scss';

import {autoUpdate, flip, FloatingPortal, offset, shift, useFloating} from '@floating-ui/react';
import DotsHorizontalIcon from '@mattermost/compass-icons/components/dots-horizontal';
import PinIcon from '@mattermost/compass-icons/components/pin';
import PinOutlineIcon from '@mattermost/compass-icons/components/pin-outline';
import {Icon} from '@mattermost/compass-ui/components/icon';
import {IconButton} from '@mattermost/compass-ui/components/icon-button';
import {MenuItem} from '@mattermost/compass-ui/components/menu-item';
import {PopoverMenu} from '@mattermost/compass-ui/components/popover-menu';
import {GlobalState} from '@mattermost/types/store';
import classNames from 'classnames';
import {getUser} from 'mattermost-redux/selectors/entities/users';
import React, {useEffect, useId, useRef, useState} from 'react';
import {useIntl} from 'react-intl';
import {useSelector} from 'react-redux';
import {hostMute} from 'src/actions';
import MutedIcon from 'src/components/icons/muted_icon';
import {logDebug} from 'src/log';
import {sessionsInCurrentCallMap} from 'src/state/session/selectors';
import {getUserDisplayName} from 'src/utils';

export type TileMenuConfig = {
    canPin: boolean;
    canMuteOthers: boolean;
    callID?: string;
    isPinned: boolean;
    onPin: (sessionID: string, name: string) => void;
    onUnpin: (name: string) => void;
};

type Options = TileMenuConfig & {
    sessionID: string;
    isSelf: boolean;

    // Focus returns here when the menu was opened with a right-click.
    contextFocusRef: React.RefObject<HTMLElement | null>;
};

type OpenSource = 'button' | 'context';

const focusItem = (menu: HTMLElement | null, index: number) => {
    const items = Array.from(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
    if (items.length === 0) {
        return;
    }
    items[(index + items.length) % items.length].focus();
};

export function usePersonName(sessionID: string, isSelf: boolean) {
    const {formatMessage} = useIntl();
    const userID = useSelector((state: GlobalState) => sessionsInCurrentCallMap(state)?.[sessionID]?.user_id);
    const profile = useSelector((state: GlobalState) => (userID ? getUser(state, userID) : undefined));
    const displayName = getUserDisplayName(profile) || formatMessage({defaultMessage: 'Unknown user'});
    if (!isSelf) {
        return displayName;
    }
    return `${displayName} ${formatMessage({defaultMessage: '(you)'})}`;
}

export function useTileMenu({
    sessionID,
    isSelf,
    canPin,
    canMuteOthers,
    callID,
    isPinned,
    onPin,
    onUnpin,
    contextFocusRef,
}: Options) {
    const {formatMessage} = useIntl();
    const name = usePersonName(sessionID, isSelf);
    const unmuted = useSelector((state: GlobalState) => Boolean(sessionsInCurrentCallMap(state)?.[sessionID]?.unmuted));
    const canMute = canMuteOthers && !isSelf && unmuted && Boolean(callID);
    const hasMenu = canPin || canMute;

    const [open, setOpen] = useState(false);
    const sourceRef = useRef<OpenSource>('button');
    const buttonRef = useRef<HTMLButtonElement | null>(null);
    const menuRef = useRef<HTMLDivElement | null>(null);
    const menuID = useId();

    const floating = useFloating({
        open,
        placement: 'bottom-end',
        strategy: 'fixed',
        middleware: [offset(4), flip(), shift({padding: 8})],
        whileElementsMounted: autoUpdate,
    });

    const close = (returnFocus: boolean) => {
        setOpen(false);
        if (!returnFocus) {
            return;
        }
        if (sourceRef.current === 'context') {
            contextFocusRef.current?.focus();
            return;
        }
        buttonRef.current?.focus();
    };

    const closeRef = useRef(close);
    closeRef.current = close;

    const [menuElement, setMenuElement] = useState<HTMLDivElement | null>(null);
    const {setFloating} = floating.refs;

    const setMenuNode = (el: HTMLDivElement | null) => {
        menuRef.current = el;
        setFloating(el);
        setMenuElement(el);
    };

    useEffect(() => {
        focusItem(menuElement, 0);
    }, [menuElement]);

    useEffect(() => {
        if (!open) {
            return undefined;
        }
        const onOutside = (e: MouseEvent) => {
            const target = e.target;
            const inside = [buttonRef.current, menuRef.current].some((el) => el && target instanceof Node && el.contains(target));
            if (!inside) {
                closeRef.current(false);
            }
        };
        document.addEventListener('mousedown', onOutside, true);
        return () => document.removeEventListener('mousedown', onOutside, true);
    }, [open]);

    const openMenu = (source: OpenSource) => {
        sourceRef.current = source;
        setOpen(true);
    };

    const onContextMenu = (e: React.MouseEvent) => {
        if (!hasMenu) {
            return;
        }
        if (e.target instanceof Element && e.target.closest('button, [role="menu"]')) {
            return;
        }
        e.preventDefault();
        openMenu('context');
    };

    const onMenuKeyDown = (e: React.KeyboardEvent) => {
        const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
        const current = items.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
            e.preventDefault();
            const next: Record<string, number> = {
                ArrowDown: current + 1,
                ArrowUp: current - 1,
                Home: 0,
                End: items.length - 1,
            };
            focusItem(menuRef.current, next[e.key]);
            return;
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close(true);
            return;
        }
        if (e.key === 'Tab') {
            close(false);
        }
    };

    const choosePin = () => {
        close(true);
        if (isPinned) {
            logDebug(`TileMenu: unpin ${sessionID}`);
            onUnpin(name);
            return;
        }
        logDebug(`TileMenu: pin ${sessionID}`);
        onPin(sessionID, name);
    };

    const chooseMute = () => {
        if (!callID) {
            return;
        }
        close(true);
        logDebug(`TileMenu: mute participant ${sessionID}`);
        hostMute(callID, sessionID);
    };

    if (!hasMenu) {
        return {menu: null, onContextMenu};
    }

    const menu = (
        <span className={classNames('TileMenu', {'TileMenu--open': open})}>
            <IconButton
                ref={(el: HTMLButtonElement | null) => {
                    buttonRef.current = el;
                    floating.refs.setReference(el);
                }}
                data-testid='calls-tile-menu'
                icon={<Icon glyph={<DotsHorizontalIcon/>}/>}
                size='x-small'
                // eslint-disable-next-line react/style-prop-object
                style='inverted'
                aria-label={formatMessage({defaultMessage: 'More options for {name}'}, {name})}
                aria-haspopup='menu'
                aria-expanded={open}
                aria-controls={open ? menuID : undefined}
                onClick={() => (open ? close(false) : openMenu('button'))}
            />
            {open &&
                <FloatingPortal>
                    <div
                        ref={setMenuNode}
                        className='TileMenu__popover'
                        style={floating.floatingStyles}
                    >
                        <PopoverMenu
                            id={menuID}
                            role='menu'
                            aria-label={formatMessage({defaultMessage: 'More options for {name}'}, {name})}
                            onKeyDown={onMenuKeyDown}
                        >
                            {canPin &&
                                <MenuItem
                                    role='menuitem'
                                    leadingVisual={<Icon glyph={isPinned ? <PinIcon/> : <PinOutlineIcon/>}/>}
                                    label={isPinned ? formatMessage({defaultMessage: 'Unpin'}) : formatMessage({defaultMessage: 'Pin'})}
                                    onClick={choosePin}
                                />
                            }
                            {canMute &&
                                <MenuItem
                                    role='menuitem'
                                    label={formatMessage({defaultMessage: 'Mute participant'})}
                                    leadingVisual={(
                                        <MutedIcon
                                            fill='var(--center-channel-color-56)'
                                            style={{width: '16px', height: '16px'}}
                                        />
                                    )}
                                    onClick={chooseMute}
                                />
                            }
                        </PopoverMenu>
                    </div>
                </FloatingPortal>
            }
        </span>
    );

    return {menu, onContextMenu};
}
