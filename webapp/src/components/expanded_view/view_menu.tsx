// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './view_menu.scss';

import {autoUpdate, flip, FloatingPortal, offset, shift, useFloating} from '@floating-ui/react';
import AppsIcon from '@mattermost/compass-icons/components/apps';
import CheckIcon from '@mattermost/compass-icons/components/check';
import {Button} from '@mattermost/compass-ui/components/button';
import {Icon} from '@mattermost/compass-ui/components/icon';
import {MenuItem} from '@mattermost/compass-ui/components/menu-item';
import {PopoverMenu} from '@mattermost/compass-ui/components/popover-menu';
import React, {useEffect, useId, useRef, useState} from 'react';
import {defineMessage, MessageDescriptor, useIntl} from 'react-intl';

import {CALL_VIEWS, CallView} from './stage_layout';

const VIEW_LABELS: Record<CallView, MessageDescriptor> = {
    speaker: defineMessage({defaultMessage: 'Speaker'}),
    'speaker-side': defineMessage({defaultMessage: 'Speaker with side strip'}),
    grid: defineMessage({defaultMessage: 'Grid'}),
};

// Speaker view: one large tile with a strip of small tiles along the top.
function ViewSpeakerGlyph() {
    return (
        <svg
            width='16'
            height='16'
            viewBox='0 0 24 24'
            fill='currentColor'
            aria-hidden='true'
            focusable='false'
            data-testid='view-glyph-speaker'
        >
            <path
                transform='translate(0 24) scale(1 -1)'
                d='M1 3V21H23V3H1M21 5V14H3V5H21M11 16V19H8V16H11M3 16H6V19H3V16M13 19V16H16V19H13M18 19V16H21V19H18Z'
            />
        </svg>
    );
}

// Speaker-side view: one large tile on the left with a column of small tiles on the right.
function ViewSpeakerSideGlyph() {
    return (
        <svg
            width='16'
            height='16'
            viewBox='0 0 24 24'
            fill='currentColor'
            aria-hidden='true'
            focusable='false'
            data-testid='view-glyph-speaker-side'
        >
            <path
                fillRule='evenodd'
                d='M1 3H23V21H1V3M3 5V19H16V5H3M18 5V8H21V5H18M18 10.5V13.5H21V10.5H18M18 16V19H21V16H18Z'
            />
        </svg>
    );
}

const VIEW_ICONS: Record<CallView, React.ComponentType> = {
    speaker: ViewSpeakerGlyph,
    'speaker-side': ViewSpeakerSideGlyph,
    grid: AppsIcon,
};

type Props = {
    view: CallView;
    onChange: (view: CallView) => void;

    // The layouts only apply to the video stage, so View is off while it isn't shown.
    disabled?: boolean;
};

const focusRadio = (menu: HTMLElement | null, index: number | 'checked') => {
    const radios = Array.from(menu?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []);
    if (radios.length === 0) {
        return;
    }
    if (index === 'checked') {
        const selected = radios.findIndex((radio) => radio.getAttribute('aria-checked') === 'true');
        radios[selected >= 0 ? selected : 0].focus();
        return;
    }
    radios[(index + radios.length) % radios.length].focus();
};

export default function ViewMenu({view, onChange, disabled = false}: Props) {
    const {formatMessage} = useIntl();
    const [open, setOpen] = useState(false);
    const buttonRef = useRef<HTMLButtonElement | null>(null);
    const menuRef = useRef<HTMLDivElement | null>(null);
    const menuID = useId();
    const SelectedIcon = VIEW_ICONS[view];

    const menu = useFloating({
        open,
        placement: 'bottom-end',
        strategy: 'fixed',
        middleware: [offset(4), flip(), shift({padding: 8})],
        whileElementsMounted: autoUpdate,
    });

    const close = (returnFocus: boolean) => {
        setOpen(false);
        if (returnFocus) {
            buttonRef.current?.focus();
        }
    };

    const closeRef = useRef(close);
    closeRef.current = close;

    const [menuElement, setMenuElement] = useState<HTMLDivElement | null>(null);
    const {setFloating} = menu.refs;

    const setMenuNode = (el: HTMLDivElement | null) => {
        menuRef.current = el;
        setFloating(el);
        setMenuElement(el);
    };

    useEffect(() => {
        focusRadio(menuElement, 'checked');
    }, [menuElement]);

    useEffect(() => {
        if (disabled) {
            setOpen(false);
        }
    }, [disabled]);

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

    const onMenuKeyDown = (e: React.KeyboardEvent) => {
        const radios = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []);
        const current = radios.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
            e.preventDefault();
            const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
            focusRadio(menuRef.current, current + step);
            return;
        }
        if (e.key === 'Home') {
            e.preventDefault();
            focusRadio(menuRef.current, 0);
            return;
        }
        if (e.key === 'End') {
            e.preventDefault();
            focusRadio(menuRef.current, radios.length - 1);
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

    const buttonLabel = formatMessage({defaultMessage: 'View'});
    const buttonName = formatMessage({defaultMessage: 'View, change call layout'});

    return (
        <>
            <Button
                ref={(el: HTMLButtonElement | null) => {
                    buttonRef.current = el;
                    menu.refs.setReference(el);
                }}
                id='calls-view-button'
                data-testid='calls-view-button'
                emphasis='tertiary'
                appearance='inverted'
                size='small'
                leadingIcon={(
                    <Icon
                        size='16'
                        glyph={<SelectedIcon/>}
                    />
                )}
                aria-label={buttonName}
                aria-haspopup='true'
                aria-expanded={open}
                aria-controls={open ? menuID : undefined}
                disabled={disabled}
                onClick={() => (open ? close(false) : setOpen(true))}
            >
                {buttonLabel}
            </Button>
            {open && !disabled &&
                <FloatingPortal>
                    <div
                        ref={setMenuNode}
                        className='ViewMenu'
                        style={menu.floatingStyles}
                    >
                        <PopoverMenu
                            id={menuID}
                            role='radiogroup'
                            aria-label={buttonName}
                            onKeyDown={onMenuKeyDown}
                        >
                            {CALL_VIEWS.map((option) => {
                                const OptionIcon = VIEW_ICONS[option];
                                const selected = option === view;
                                return (
                                    <MenuItem
                                        key={option}
                                        role='radio'
                                        aria-checked={selected}
                                        label={formatMessage(VIEW_LABELS[option])}
                                        leadingVisual={(
                                            <Icon
                                                size='16'
                                                glyph={<OptionIcon/>}
                                            />
                                        )}
                                        trailingElement={selected}
                                        trailingVisual={(
                                            <Icon
                                                size='16'
                                                glyph={<CheckIcon/>}
                                            />
                                        )}
                                        onClick={() => {
                                            close(true);
                                            onChange(option);
                                        }}
                                    />
                                );
                            })}
                        </PopoverMenu>
                    </div>
                </FloatingPortal>
            }
        </>
    );
}
