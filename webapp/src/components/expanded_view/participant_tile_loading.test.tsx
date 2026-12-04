// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {UserProfile} from '@mattermost/types/users';
import {render, screen} from '@testing-library/react';
import React from 'react';

import {TileSize} from './participant_cell';
import {ParticipantTileLoading} from './participant_tile_loading';

// participant_cell pulls in the dot menu, whose @floating-ui UMD build doesn't load under jest.
jest.mock('src/components/dot_menu/dot_menu', () => ({
    __esModule: true,
    default: 'div',
    DotMenuButton: 'div',
    DropdownMenu: 'div',
    DropdownMenuItem: 'div',
}));

const callee = {id: 'callee-id', username: 'kathryn', first_name: 'Kathryn', last_name: 'Wheeler'} as UserProfile;

const renderTile = (morphAvatar?: boolean) => render(
    <ul>
        <ParticipantTileLoading
            userID={callee.id}
            profile={callee}
            tileSize={TileSize.Medium}
            morphAvatar={morphAvatar}
        />
    </ul>,
);

const addStageTile = (userID: string) => {
    const tile = document.createElement('div');
    tile.setAttribute('data-calls-morph-tile', userID);
    tile.setAttribute('data-calls-morph-size', '128');
    document.body.appendChild(tile);
};

describe('ParticipantTileLoading', () => {
    afterEach(() => {
        Reflect.deleteProperty(HTMLElement.prototype, 'animate');
        document.body.innerHTML = '';
    });

    test('shows the person being called with a pulsing avatar', () => {
        const {container} = renderTile();

        expect(screen.getByText('Kathryn Wheeler')).toBeInTheDocument();
        expect(screen.getByRole('listitem')).toHaveClass('pulsingAnimation');
        expect(container.querySelector('img')).toHaveAttribute('src', expect.stringContaining('/users/callee-id/image'));
    });

    test.each([
        [true, callee.id],
        [false, null],
    ])('marks the avatar as able to slide to the video stage only when asked (morphAvatar: %s)', (morphAvatar, marker) => {
        const {container} = renderTile(morphAvatar);

        expect(container.querySelector('[data-calls-morph-avatar]')?.getAttribute('data-calls-morph-avatar') ?? null).toBe(marker);
    });

    test.each([
        ['slides in from its tile', callee.id, 'participantCell--morphIn'],
        ['fades in when the stage has no tile for them', 'someone-else', 'participantCell--fadeIn'],
    ])('coming back from the video stage, %s', (_, tileUserID, className) => {
        HTMLElement.prototype.animate = jest.fn(() => ({cancel: jest.fn(), onfinish: null}) as unknown as Animation);
        addStageTile(tileUserID);

        renderTile(true);

        expect(screen.getByRole('listitem')).toHaveClass(className);
    });
});
