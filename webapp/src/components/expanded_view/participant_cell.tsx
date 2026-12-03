// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './participant_cell.scss';

import {Reaction} from '@mattermost/calls-common/lib/types';
import HandRightIcon from '@mattermost/compass-icons/components/hand-right';
import classNames from 'classnames';
import React from 'react';
import {useIntl} from 'react-intl';
import Avatar from 'src/components/avatar/avatar';
import {HostBadge} from 'src/components/badge';
import DotMenu, {DotMenuButton} from 'src/components/dot_menu/dot_menu';
import {Emoji} from 'src/components/emoji/emoji';
import {StyledDropdownMenu} from 'src/components/expanded_view/styled_components';
import {HostControlsMenu} from 'src/components/host_controls_menu';
import MutedIcon from 'src/components/icons/muted_icon';
import {ThreeDotsButton} from 'src/components/icons/three_dots';
import UnmutedIcon from 'src/components/icons/unmuted_icon';
import {useHostControls} from 'src/components/use_host_controls';
import styled from 'styled-components';

import {GridAvatarMorph, useGridAvatarMorph} from './avatar_morph';

export enum TileSize {
    Small,
    Medium,
    Large,
    ExtraLarge,
}

export type Props = {
    name: string,
    size: TileSize,
    pictureURL?: string,
    isMuted: boolean,
    isHandRaised: boolean,
    reaction?: Reaction,
    isSpeaking: boolean,
    isYou: boolean,
    isHost: boolean,
    iAmHost: boolean,
    showHostBadge?: boolean,
    callID?: string,
    userID: string,
    sessionID: string,
    onRemove: () => void,
    isSharingScreen?: boolean,

    // In a video call, the avatar slides to and from the person's tile on the video stage.
    morphAvatar?: boolean,
}

export const tileSizePropsMap = {
    [TileSize.Small]: {
        avatarSize: 72,
        fontSize: 12,
        lineHeight: 16,
        gap: 8,
        padding: 12,
        iconPadding: 4,
        iconSize: 16,
        dotMenuIconSize: 12,
    },
    [TileSize.Medium]: {
        avatarSize: 96,
        fontSize: 12,
        lineHeight: 16,
        gap: 12,
        padding: 16,
        iconPadding: 6,
        iconSize: 16,
        dotMenuIconSize: 16,
    },
    [TileSize.Large]: {
        avatarSize: 120,
        fontSize: 12,
        lineHeight: 16,
        gap: 12,
        padding: 20,
        iconPadding: 8,
        iconSize: 20,
        dotMenuIconSize: 16,
    },
    [TileSize.ExtraLarge]: {
        avatarSize: 156,
        fontSize: 14,
        lineHeight: 20,
        gap: 12,
        padding: 26,
        iconPadding: 8,
        iconSize: 24,
        dotMenuIconSize: 20,
    },
};

export default function ParticipantCell({
    name,
    size,
    pictureURL,
    isMuted,
    isHandRaised,
    reaction,
    isSpeaking,
    isYou,
    isHost,
    iAmHost,
    showHostBadge = true,
    callID,
    userID,
    sessionID,
    onRemove,
    isSharingScreen = false,
    morphAvatar = false,
}: Props) {
    const {formatMessage} = useIntl();
    const {hoverOn, hoverOff, onOpenChange, hostControlsAvailable, showHostControls} = useHostControls(isYou, isHost, iAmHost);
    const avatarMorph = useGridAvatarMorph(userID, morphAvatar);

    const MuteIcon = isMuted ? MutedIcon : UnmutedIcon;

    if (!pictureURL) {
        return null;
    }

    const innerParticipant = (
        <>
            <div className='participantCell__avatarWrap'>
                <MorphableAvatar
                    morph={morphAvatar ? avatarMorph : null}
                >
                    <Avatar
                        size={tileSizePropsMap[size].avatarSize}
                        fontSize={tileSizePropsMap[size].fontSize}
                        border={false}
                        url={pictureURL}
                    />
                </MorphableAvatar>
                {isSpeaking &&
                    <span
                        className='participantCell__talkingRing'
                        data-testid='talking-ring'
                        aria-hidden={true}
                    />
                }

                <MuteIconWrapper
                    className='participantCell__badge'
                    $isMuted={isMuted}
                    $padding={tileSizePropsMap[size].iconPadding}
                    $size={tileSizePropsMap[size].iconSize}
                >
                    <MuteIcon
                        data-testid={isMuted ? 'muted' : 'unmuted'}
                    />
                </MuteIconWrapper>

                {isHandRaised &&
                    <ReactionWrapper
                        className='participantCell__badge'
                        $isHandRaised={isHandRaised}
                        $padding={tileSizePropsMap[size].iconPadding}
                        $size={tileSizePropsMap[size].iconSize}
                        title={formatMessage({defaultMessage: 'Hand raised'})}
                        data-testid={'raised-hand'}
                    >
                        <HandRightIcon/>
                    </ReactionWrapper>
                }
                {!isHandRaised && reaction &&
                    <ReactionWrapper
                        className='participantCell__badge'
                        $isHandRaised={isHandRaised}
                        $padding={tileSizePropsMap[size].iconPadding}
                        $size={tileSizePropsMap[size].iconSize}
                    >
                        <Emoji
                            emoji={reaction.emoji}
                            size={tileSizePropsMap[size].iconSize}
                        />
                    </ReactionWrapper>
                }
            </div>

            <span
                className='participantName'
                style={{
                    fontSize: `${tileSizePropsMap[size].fontSize}px`,
                    lineHeight: `${tileSizePropsMap[size].lineHeight}px`,
                }}
            >
                {name}
            </span>

            {isHost && showHostBadge && <HostBadge data-testid={'host-badge'}/>}
        </>
    );

    if (hostControlsAvailable) {
        return (
            <li
                className={classNames('participantCell', morphClass(avatarMorph.morph), {showHostControls})}
                style={{
                    width: tileSizePropsMap[size].avatarSize + (tileSizePropsMap[size].padding * 2),
                    padding: tileSizePropsMap[size].padding,
                    gap: tileSizePropsMap[size].gap,
                }}
                onMouseEnter={hoverOn}
                onMouseLeave={hoverOff}
            >
                {showHostControls &&
                    <StyledDotMenu
                        icon={
                            <StyledThreeDotsButton
                                data-testid={'three-dots-button'}
                                $size={tileSizePropsMap[size].dotMenuIconSize}
                            />
                        }
                        dotMenuButton={StyledDotMenuButton}
                        dropdownMenu={StyledDropdownMenu}
                        title={formatMessage({defaultMessage: 'Host controls'})}
                        placement={'bottom-start'}
                        strategy={'fixed'}
                        onOpenChange={onOpenChange}
                        $pos={size === TileSize.Small ? 2 : 4}
                    >
                        <HostControlsMenu
                            callID={callID}
                            userID={userID}
                            sessionID={sessionID}
                            isMuted={isMuted}
                            isSharingScreen={isSharingScreen}
                            isHandRaised={isHandRaised}
                            isHost={isHost}
                            onRemove={onRemove}
                        />
                    </StyledDotMenu>
                }
                {innerParticipant}
            </li>
        );
    }

    return (
        <li
            className={classNames('participantCell', morphClass(avatarMorph.morph))}
            style={{
                width: `${tileSizePropsMap[size].avatarSize + (tileSizePropsMap[size].padding * 2)}px`,
                padding: `${tileSizePropsMap[size].padding}px`,
                gap: `${tileSizePropsMap[size].gap}px`,
            }}
        >
            {innerParticipant}
        </li>
    );
}

export const morphClass = (morph: GridAvatarMorph) => ({
    'participantCell--morphIn': morph === 'fly',
    'participantCell--fadeIn': morph === 'fade',
});

type MorphableAvatarProps = {
    morph: ReturnType<typeof useGridAvatarMorph> | null;
    children: React.ReactNode;
};

export function MorphableAvatar({morph, children}: MorphableAvatarProps) {
    if (!morph) {
        return <>{children}</>;
    }
    return (
        <div
            ref={morph.ref}
            className='participantCell__avatar'
            {...morph.attrs}
        >
            {children}
        </div>
    );
}

const MuteIconWrapper = styled.div<{$isMuted: boolean, $padding: number, $size: number}>`
  position: absolute;
  display: flex;
  justify-content: center;
  align-items: center;
  bottom: 0;
  right: 0;
  border-radius: 20px;
  padding: ${({$padding}) => $padding}px;
  background: ${({$isMuted}) => ($isMuted ? 'color-mix(in srgb, var(--calls-bg), var(--button-color) 12%)' : '#3DB887')};

  svg {
    width: ${({$size}) => $size}px;
    height: ${({$size}) => $size}px;
    fill: white;
  }
`;

const ReactionWrapper = styled.div<{$isHandRaised: boolean, $padding: number, $size: number}>`
  position: absolute;
  display: flex;
  justify-content: center;
  align-items: center;
  bottom: 0;
  left: 0;
  border-radius: 20px;
  padding: ${({$padding}) => $padding}px;
  background: ${({$isHandRaised}) => ($isHandRaised ? 'var(--color-neutral-1050)' : 'color-mix(in srgb, var(--calls-bg), var(--button-color) 12%)')};
  color: var(--color-yellow-500);
  font-size: ${({$size}) => $size}px;

  svg {
    width: ${({$size}) => $size}px;
    height: ${({$size}) => $size}px;
    fill: ${({$isHandRaised}) => ($isHandRaised ? 'currentColor' : 'white')};
  }
`;

const StyledThreeDotsButton = styled(ThreeDotsButton)<{ $size: number }>`
    fill: rgba(var(--sidebar-text-rgb), 0.56);
    width: ${({$size}) => $size}px;
    height: ${({$size}) => $size}px;
`;

const StyledDotMenuButton = styled(DotMenuButton)`
    background-color: ${(props) => (props.$isActive ? 'rgba(var(--sidebar-text-rgb), 0.16)' : 'transparent')};

    &:hover {
        background-color: ${(props) => (props.$isActive ? 'rgba(var(--sidebar-text-rgb), 0.16)' : 'rgba(var(--sidebar-text-rgb), 0.16)')};
    }
`;

const StyledDotMenu = styled(DotMenu)<{$pos: number}>`
    position: absolute;
    top: ${({$pos}) => $pos}px;
    right: ${({$pos}) => $pos}px;
`;
