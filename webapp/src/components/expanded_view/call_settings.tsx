// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React, {useEffect, useRef, useState} from 'react';
import {useIntl} from 'react-intl';
import {useDispatch, useSelector} from 'react-redux';
import {openCallsUserSettings} from 'src/actions';
import CCIcon from 'src/components/icons/cc_icon';
import HorizontalDotsIcon from 'src/components/icons/horizontal_dots';
import RecordCircleIcon from 'src/components/icons/record_circle';
import RecordSquareIcon from 'src/components/icons/record_square';
import SettingsWheelIcon from 'src/components/icons/settings_wheel';
import {areLiveCaptionsAvailableInCurrentCall} from 'src/selectors';
import styled from 'styled-components';

import ControlsButton from './controls_button';

type CallSettingsMenuButtonProps = {
    id: string;
    icon: React.ReactNode;
    label: string;
    onClick: () => void;
    disabled?: boolean;
}

const CallSettingsMenuButton = ({id, icon, label, onClick, disabled}: CallSettingsMenuButtonProps) => {
    return (
        <li
            className='MenuItem'
            role='menuitem'
            aria-label={label}
        >
            <CallSettingsMenuButtonWrapper
                id={id}
                className='style--none'
                onClick={onClick}
                disabled={disabled}
            >
                {icon}
                {label}
            </CallSettingsMenuButtonWrapper>
        </li>
    );
};

const CallSettingsMenuButtonWrapper = styled.button`
&&& {
  display: flex;
  align-items: center;
  gap: 16px;
  line-height: 20px;
  font-size: 14px;
  padding: 6px 20px 6px 16px;

  svg {
      width: 16px;
      height: 16px;
      fill: rgba(var(--center-channel-color-rgb), 0.56);
  }
}
`;

// Lets the call window offer recording from this menu instead of its own button.
export type RecordMenuItem = {
    isRecording: boolean;
    disabled: boolean;
    onToggle: () => void;
};

type CallSettingsProps = {
    onLiveCaptionsToggle: () => void;
    showLiveCaptions: boolean;
    recordItem?: RecordMenuItem;
}

export function CallSettings({onLiveCaptionsToggle, showLiveCaptions, recordItem}: CallSettingsProps) {
    const showCCButton = useSelector(areLiveCaptionsAvailableInCurrentCall);
    const {formatMessage} = useIntl();
    const dispatch = useDispatch();

    const onAdditionalSettingsClick = () => {
        dispatch(openCallsUserSettings());
    };

    const showAdditionalSetttingsButton = Boolean(window.WebappUtils.openUserSettings);

    return (
        <div
            className='Menu'
            id='calls-popout-settings-menu'
            role='menu'
        >
            <MenuList
                className='Menu__content dropdown-menu'
                role='menu'
            >
                {recordItem && (
                    <CallSettingsMenuButton
                        id='calls-popout-record-button'
                        icon={recordItem.isRecording ? <RecordSquareIcon/> : <RecordCircleIcon/>}
                        label={recordItem.isRecording ? formatMessage({defaultMessage: 'Stop recording'}) : formatMessage({defaultMessage: 'Start recording'})}
                        onClick={recordItem.onToggle}
                        disabled={recordItem.disabled}
                    />
                )}

                {Boolean(recordItem) && (showCCButton || showAdditionalSetttingsButton) && (
                    <li className='MenuGroup menu-divider'/>
                )}

                {showCCButton && (
                    <CallSettingsMenuButton
                        id='calls-popout-cc-button'
                        icon={<CCIcon/>}
                        label={showLiveCaptions ? formatMessage({defaultMessage: 'Hide live captions'}) : formatMessage({defaultMessage: 'Show live captions'})}
                        onClick={onLiveCaptionsToggle}
                    />
                )}
                {showAdditionalSetttingsButton && (
                    <CallSettingsMenuButton
                        id='calls-popout-additional-settings-button'
                        icon={<SettingsWheelIcon/>}
                        label={formatMessage({defaultMessage: 'Additional settings'})}
                        onClick={onAdditionalSettingsClick}
                    />
                )}
            </MenuList>
        </div>
    );
}

const MenuList = styled.ul`
&&& {
    position: absolute;
    width: 280px;
    min-width: 280px;
    top: auto;
    bottom: calc(4px + 100%);
    left: calc(-280px + 100%);
    border-radius: 8px;
    background: var(--center-channel-bg);
    color: var(--center-channel-color);
}
`;

type CallSettingsButtonProps = {
    onLiveCaptionsToggle: () => void;
    showLiveCaptions: boolean;
    recordItem?: RecordMenuItem;
};

export function CallSettingsButton({onLiveCaptionsToggle, showLiveCaptions, recordItem}: CallSettingsButtonProps) {
    const [showCallSettings, setShowCallSettings] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    const {formatMessage} = useIntl();

    const closeOnBlur = (e: Event) => {
        if (ref && ref.current && e.target && ref.current.contains(e.target as Node)) {
            return;
        }

        setShowCallSettings(false);
    };

    const closeOnEscape = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
            setShowCallSettings(false);
        }
    };

    useEffect(() => {
        document.addEventListener('click', closeOnBlur, true);
        document.addEventListener('keyup', closeOnEscape, true);
        return () => {
            document.removeEventListener('click', closeOnBlur, true);
            document.removeEventListener('keyup', closeOnEscape, true);
        };
    }, []);

    const onCCButtonToggle = () => {
        onLiveCaptionsToggle();
        setShowCallSettings(false);
    };

    const toolTipText = formatMessage({defaultMessage: 'More options'});

    return (
        <CallSettingsButtonWrapper
            ref={ref}
        >
            {showCallSettings && (
                <CallSettings
                    onLiveCaptionsToggle={onCCButtonToggle}
                    showLiveCaptions={showLiveCaptions}
                    recordItem={recordItem && {
                        ...recordItem,
                        onToggle: () => {
                            setShowCallSettings(false);
                            recordItem.onToggle();
                        },
                    }}
                />
            )}
            <ControlsButton
                id='calls-popout-settings-button'
                ariaLabel={toolTipText}
                ariaControls='calls-popout-settings-menu'
                ariaExpanded={showCallSettings}
                onToggle={() => setShowCallSettings(!showCallSettings)}
                icon={
                    <HorizontalDotsIcon
                        style={{width: '20px', height: '20px'}}
                    />
                }
                tooltipText={toolTipText}
                bgColor={showCallSettings ? 'white' : ''}
                bgColorHover={showCallSettings ? 'rgba(255, 255, 255, 0.92)' : ''}
                iconFill={showCallSettings ? 'rgba(var(--calls-bg-rgb), 0.80)' : ''}
                iconFillHover={showCallSettings ? 'var(--calls-bg)' : ''}

            />
        </CallSettingsButtonWrapper>
    );
}

const CallSettingsButtonWrapper = styled.div`
  position: relative;
`;
