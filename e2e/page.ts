// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {expect, Locator, Page} from '@playwright/test';

import {apiGetGroupChannel} from './channels';
import {baseURL, channelHeaderCallButton, coreCallMenuButton, defaultTeam, pluginID} from './constants';
import {getChannelNamesForTest, getHTTPHeaders} from './utils';

export type CallSurface = 'widget' | 'popout';

export type RemoteVideoSource = 'camera' | 'screen_share';

export type FrameSize = {
    width: number;
    height: number;
};

async function expectFrameSize(read: () => Promise<FrameSize>, min: FrameSize, what: string) {
    let last: FrameSize = {width: 0, height: 0};
    await expect.poll(async () => {
        last = await read();
        return last.height;
    }, {
        message: `${what} never reached ${min.height} lines`,
        timeout: 30000,
    }).toBeGreaterThanOrEqual(min.height);
    expect(last.width, `${what} is ${last.width}x${last.height}`).toBeGreaterThanOrEqual(min.width);
}

// eslint-disable-next-line no-shadow
export enum HostControlAction {
    Mute = 'Mute participant',
    StopScreenshare = 'Stop screen share',
    LowerHand = 'Lower hand',
    MakeHost = 'Make host',
    Remove = 'Remove from call',
}

// eslint-disable-next-line no-shadow
export enum HostNotice {
    LowerHand = 'notice-lower-hand',
    HostChanged = 'notice-host-changed',
    Removed = 'notice-removed',
}

export default class PlaywrightDevPage {
    readonly page: Page;

    constructor(page: Page) {
        this.page = page;
    }

    async goto() {
        await this.page.goto(`${baseURL}/${defaultTeam}/channels/${getChannelNamesForTest()[0]}`);
    }

    async goToChannel(name: string) {
        await this.page.goto(`${baseURL}/${defaultTeam}/channels/${name}`);
    }

    async gotoDM(username: string) {
        await this.page.goto(`${baseURL}/${defaultTeam}/messages/@${username}`);
    }

    // Assuming user only has one GM channel during the test, for simplicity
    async getGMChannel(userName: string) {
        return apiGetGroupChannel(this.page.request, userName);
    }

    async goToGM(userName: string) {
        const channel = await this.getGMChannel(userName);
        await this.page.goto(`${baseURL}/${defaultTeam}/channels/${channel.name}`);
        return channel;
    }

    async leaveCall() {
        await this.leaveFromWidget();
        await this.page.waitForFunction(() => !window.callsClient || window.callsClient.isDisconnected);
        await expect(this.page.locator('#calls-widget')).toBeHidden();
    }

    async startCall() {
        const startCallButton = this.page.locator(channelHeaderCallButton);
        await expect(startCallButton).toBeVisible();
        await startCallButton.click();
        await this.page.waitForFunction(() => window.callsClient && window.callsClient.isConnected && !window.callsClient.isDisconnected);

        // Wait for the plugin's WS-driven call state (host/sessions) to land in Redux
        // before returning, so a following action (e.g. /call end, which reads the host)
        // doesn't race the hydration. See MM-69019.
        await this.page.waitForFunction(() => window.e2eCallStateLoaded?.());
        await expect(this.page.locator('#calls-widget')).toBeVisible();
    }

    async slashCallEnd() {
        await this.sendSlashCommand('/call end');

        // Only the error modal is left now that ending a call takes no confirmation, and it
        // only shows up when the request fails. Checking isVisible() inline would be a
        // non-blocking point-in-time check that races past a modal rendering a few hundred
        // ms after /call end, so wait for it and treat its absence as success.
        const errorModal = this.page.locator('.modal-content');
        await errorModal.waitFor({state: 'visible', timeout: 2000}).catch(() => undefined);

        if (await errorModal.isVisible()) {
            await errorModal.getByRole('button', {name: 'Understood'}).click();
        }
    }

    async joinCall() {
        const joinCallButton = this.page.locator(channelHeaderCallButton);
        await expect(joinCallButton).toBeVisible();
        await joinCallButton.click();
        await this.page.waitForFunction(() => window.callsClient && window.callsClient.isConnected && !window.callsClient.isDisconnected);

        // See startCall() — wait for WS hydration before returning (MM-69019).
        await this.page.waitForFunction(() => window.e2eCallStateLoaded?.());
        await expect(this.page.locator('#calls-widget')).toBeVisible();
    }

    // hasCoreCallMenu is whether the webapp draws the call buttons through its own call menu (Mattermost 12.4+)
    // rather than Calls' header button and the older profile popover button. Call it with a channel open.
    async hasCoreCallMenu() {
        await expect(this.page.locator(channelHeaderCallButton)).toBeVisible();
        return (await this.page.locator(coreCallMenuButton).count()) > 0;
    }

    // Answers from the incoming call notification, the way the callee joins a ringing direct message call.
    async answerIncomingCall() {
        const notification = this.page.getByTestId('call-incoming');
        await expect(notification).toBeVisible();
        await notification.getByRole('button', {name: 'Join'}).click();
        await this.page.waitForFunction(() => window.callsClient && window.callsClient.isConnected && !window.callsClient.isDisconnected);
        await this.page.waitForFunction(() => window.e2eCallStateLoaded?.());
        await expect(this.page.locator('#calls-widget')).toBeVisible();
    }

    async openPopout() {
        const [popOut, _] = await Promise.all([
            this.page.context().waitForEvent('page'),
            this.page.click('#calls-widget-expand-button'),
        ]);
        return new PlaywrightDevPage(popOut);
    }

    async enableCalls() {
        const channelHeaderButton = this.page.locator('#channelHeaderDropdownButton');
        await expect(channelHeaderButton).toBeVisible();
        await channelHeaderButton.click();
        await this.page.getByText('More actions').hover();
        const enableCallsButton = this.page.getByText('Enable calls');
        await expect(enableCallsButton).toBeVisible();
        await enableCallsButton.click();
        const startCallButton = this.page.locator(channelHeaderCallButton);
        await expect(startCallButton).toBeVisible();
    }

    async disableCalls() {
        // Use the REST API directly (same pattern as afterEach cleanup) so the POST
        // is guaranteed to complete with proper CSRF auth before we verify Redux state.
        const chanResp = await this.page.request.get(
            `${baseURL}/api/v4/teams/name/${defaultTeam}/channels/name/${getChannelNamesForTest()[0]}`,
        );
        const channel = await chanResp.json();

        const postResp = await this.page.request.post(
            `${baseURL}/plugins/${pluginID}/${channel.id}`,
            {
                headers: await getHTTPHeaders(this.page.request),
                data: {enabled: false},
            },
        );
        if (!postResp.ok()) {
            throw new Error(`disableCalls: POST failed with status ${postResp.status()}`);
        }

        // Open dropdown and wait for "Enable calls" — confirms the WS event
        // propagated and callsExplicitlyDisabled is now true in Redux.
        const channelHeaderButton = this.page.locator('#channelHeaderDropdownButton');
        await channelHeaderButton.click();
        await this.page.getByText('More actions').hover();
        await expect(this.page.getByText('Enable calls')).toBeVisible();
        await this.page.keyboard.press('Escape');
    }

    wait(ms: number) {
        return new Promise((res) => {
            setTimeout(() => res(true), ms);
        });
    }

    async openWidget(channelName: string) {
        const resp = await this.page.request.get(`${baseURL}/api/v4/teams/name/${defaultTeam}/channels/name/${channelName}`);
        const channel = await resp.json();

        await this.page.setExtraHTTPHeaders({
            'X-Calls-E2E': 'true',
        });
        await this.page.goto(`${baseURL}/plugins/${pluginID}/standalone/widget.html?call_id=${channel.id}`);
        await expect(this.page.locator('#calls-widget')).toBeVisible();
        await expect(this.page.getByTestId('calls-widget-loading-overlay')).toBeHidden();
    }

    async hideDocument(hide = true) {
        await this.page.evaluate((hidden) => {
            Object.defineProperty(document, 'visibilityState', {value: hidden ? 'hidden' : 'visible', writable: true});
            Object.defineProperty(document, 'hidden', {value: hidden, writable: true});
            document.dispatchEvent(new Event('visibilitychange'));
        }, hide);
    }

    async expectNotifications(numDesktopNotificationsRejected: number, numDesktopNotificationsSent: number, numNotificationsSounded: number, numNotificationsStoppedAt: number) {
        const desktopNotificationsRejected = await this.page.evaluate(() => {
            return window.e2eDesktopNotificationsRejected || [];
        });
        const notificationsSoundedAt = await this.page.evaluate(() => {
            return window.e2eNotificationsSoundedAt || [];
        });
        const desktopNotificationsSent = await this.page.evaluate(() => {
            return window.e2eDesktopNotificationsSent || [];
        });
        const notificationsSoundStoppedAt = await this.page.evaluate(() => {
            return window.e2eNotificationsSoundStoppedAt || [];
        });
        await expect(desktopNotificationsRejected.length).toEqual(numDesktopNotificationsRejected);
        await expect(desktopNotificationsSent.length).toEqual(numDesktopNotificationsSent);
        await expect(notificationsSoundedAt.length).toEqual(numNotificationsSounded);
        await expect(notificationsSoundStoppedAt.length).toEqual(numNotificationsStoppedAt);
    }

    async unmute() {
        await this.page.locator('#voice-mute-unmute').click();
    }

    async sendSlashCommand(cmd: string) {
        await this.page.locator('#post_textbox').fill(cmd);
        await this.page.getByTestId('SendMessageButton').click();
    }

    async expectHostToBe(name: string) {
        const list = await this.getWidgetParticipantList();
        await expect(list).toBeVisible();

        await expect(this.page.getByTestId('participant-list-host')).toContainText(name);
        await expect(this.page.getByTestId('participant-list-host').getByTestId('participant-list-host-badge')).toBeVisible();
    }

    async expectHostToBeOnPopout(name: string) {
        await expect(this.page.getByTestId('host-badge').locator('..')).toContainText(name);
    }

    async getDropdownMenu(name: string) {
        const list = await this.getWidgetParticipantList();
        await expect(list).toBeVisible();
        await list.getByText(name).hover();
        await list.getByTestId('three-dots-button').click();
        return list.getByTestId('dropdownmenu');
    }

    async closeDropdownMenu() {
        const list = await this.getWidgetParticipantList();
        await expect(list).toBeVisible();
        return list.locator('.MenuHeader').click();
    }

    async clickHostControlOnWidget(name: string, action: HostControlAction) {
        const menu = await this.getDropdownMenu(name);
        await menu.getByText(action).click();

        if (action === HostControlAction.Remove) {
            const banner = this.page.getByTestId('calls-widget-banner-remove');
            await expect(banner).toBeVisible();
            await banner.getByText('Yes, remove').click();
        }

        // wait for the roundtrip and update
        await this.wait(500);
    }

    async getDropdownMenuOnPopout(name: string) {
        const list = this.page.locator('#calls-expanded-view-participants-grid');
        await list.getByText(name).hover();
        await list.getByTestId('menuButtonHost controls').click();
        return list.getByTestId('dropdownmenu');
    }

    async closeDropdownMenuOnPopout() {
        const list = this.page.getByTestId('calls-expanded-view-top-container');
        await list.click();
    }

    async clickHostControlOnPopout(name: string, action: HostControlAction) {
        const menu = await this.getDropdownMenuOnPopout(name);
        await menu.getByText(action).click();

        if (action === HostControlAction.Remove) {
            const banner = this.page.getByTestId('remove-confirmation');
            await expect(banner).toBeVisible();
            await banner.getByText('Yes, remove').click();
        }

        // wait for the roundtrip and update
        await this.wait(500);
    }

    async getDropdownMenuOnPopoutRHS(name: string) {
        const list = this.page.getByTestId('rhs-participant-list');
        await list.getByText(name).hover();
        await list.getByTestId('menuButtonHost controls').click();
        return list.getByTestId('dropdownmenu');
    }

    async closeDropdownMenuOnPopoutRHS(name: string) {
        const list = this.page.getByTestId('rhs-participant-list');
        await list.getByText(name).click();
    }

    async clickHostControlOnPopoutRHS(name: string, action: HostControlAction) {
        await this.openRHSOnPopout();
        const menu = await this.getDropdownMenuOnPopoutRHS(name);
        await menu.getByText(action).click();

        if (action === HostControlAction.Remove) {
            const banner = this.page.getByTestId('remove-confirmation');
            await expect(banner).toBeVisible();
            await banner.getByText('Yes, remove').click();
        }

        // wait for the roundtrip and update
        await this.wait(500);
    }

    async getWidgetParticipantList() {
        if (!await this.page.locator('#calls-widget-participants-list').isVisible()) {
            await this.page.locator('#calls-widget-participants-button').click();
        }
        return this.page.locator('#calls-widget-participants-list');
    }

    async muteOthers() {
        const list = await this.getWidgetParticipantList();
        await expect(list).toBeVisible();
        await list.getByRole('button', {name: 'Mute others'}).click();
    }

    async muteOthersOnPopoutRHS() {
        const list = this.page.getByTestId('rhs-participant-list');
        await list.getByRole('button', {name: 'Mute others'}).click();
    }

    async expectNotice(notice: HostNotice, name: string) {
        await expect(this.page.getByTestId(notice).first()).toContainText(name);
    }

    async expectParticipantGoneOnPopout(name: string) {
        const list = this.page.locator('#calls-expanded-view-participants-grid');
        await expect(list.getByText(name)).toBeHidden();
    }

    async expectNoticeOnPopout(notice: HostNotice, name: string) {
        await expect(this.page.getByTestId(notice).last()).toContainText(name);
    }

    async raiseHand() {
        await this.page.locator('#calls-widget-toggle-menu-button').click();
        await this.page.locator('#raise-hand').click();
    }

    async expectRaisedHand(name: string) {
        const list = await this.getWidgetParticipantList();
        await expect(list).toBeVisible();
        await expect(list.getByText(name).locator('..').getByTestId('raised-hand')).toBeVisible();
    }

    async expectRaisedHandOnPopout(name: string) {
        const list = this.page.locator('#calls-expanded-view-participants-grid');
        await expect(list.getByText(name).locator('..').getByTestId('raised-hand')).toBeVisible();
    }

    async expectUnRaisedHand(name: string) {
        const list = await this.getWidgetParticipantList();
        await expect(list).toBeVisible();
        await expect(list.getByText(name).locator('..').getByTestId('raised-hand')).toBeHidden();
    }

    async expectUnRaisedHandOnPoput(name: string) {
        const list = this.page.locator('#calls-expanded-view-participants-grid');
        await expect(list.getByText(name).locator('..').getByTestId('raised-hand')).toBeHidden();
    }

    async raiseHandOnPopout() {
        if (!await this.page.locator('#calls-popout-emoji-bar').isVisible()) {
            await this.page.locator('#calls-popout-emoji-picker-button').click();
        }
        await expect(this.page.locator('#calls-popout-emoji-bar')).toBeVisible();
        await this.page.getByTestId('raise-hand-button').click();
    }

    async lowerHandOnPopout() {
        if (!await this.page.locator('#calls-popout-emoji-bar').isVisible()) {
            await this.page.locator('#calls-popout-emoji-picker-button').click();
        }
        await expect(this.page.locator('#calls-popout-emoji-bar')).toBeVisible();
        await this.page.getByTestId('lower-hand-button').click();
    }

    async sendQuickReactionOnPopout(emojiName: string) {
        if (!await this.page.locator('#calls-popout-emoji-bar').isVisible()) {
            await this.page.locator('#calls-popout-emoji-picker-button').click();
        }
        await expect(this.page.locator('#calls-popout-emoji-bar')).toBeVisible();
        await this.page.getByTestId(`reaction-quick-${emojiName}`).click();
    }

    async expectReactionChipOnPopout(text: string) {
        const stream = this.page.getByTestId('reaction-stream');
        await expect(stream.getByTestId('reaction-chip').filter({hasText: text})).toBeVisible();
    }

    async expectReactionChipHiddenOnPopout(text: string) {
        const stream = this.page.getByTestId('reaction-stream');
        await expect(stream.getByTestId('reaction-chip').filter({hasText: text})).toBeHidden();
    }

    async expectRaisedHandChipOnPopout(user: string) {
        const stream = this.page.getByTestId('reaction-stream');
        await expect(stream.getByTestId('raised-hand-chip')).toContainText(user);
    }

    async expectRaisedHandChipHiddenOnPopout() {
        const stream = this.page.getByTestId('reaction-stream');
        await expect(stream.getByTestId('raised-hand-chip')).toBeHidden();
    }

    async waitForChannelCallState(channelID: string) {
        await this.page.waitForFunction(
            (cid) => Boolean(cid && window.e2eCallStateLoaded?.(cid)),
            channelID,
            {timeout: 10000},
        );
    }

    async expectMuted(name: string, muted: boolean) {
        const list = await this.getWidgetParticipantList();
        await expect(list).toBeVisible();
        await expect(list.getByText(name).locator('..').getByTestId(muted ? 'muted' : 'unmuted')).toBeVisible();
    }

    async expectMutedOnPopout(name: string, muted: boolean) {
        const list = this.page.locator('#calls-expanded-view-participants-grid');
        await expect(list.getByText(name).locator('..').getByTestId(muted ? 'muted' : 'unmuted')).toBeVisible();
    }

    async expectRemovedModal() {
        const modalHeader = this.page.locator('#call-error-modal');
        await expect(modalHeader).toBeVisible();
        await expect(modalHeader).toContainText('You were removed from the call');
        await modalHeader.getByRole('button', {name: 'Close'}).click();
    }

    async shareScreen() {
        await this.page.locator('#calls-widget-toggle-menu-button').click();
        await this.page.locator('#calls-widget-menu-screenshare').click();

        await expect(this.page.locator('#screen-player')).toBeVisible();
    }

    async expectScreenShared() {
        await expect(this.page.locator('#screen-player')).toBeVisible();

        await this.page.waitForFunction(() => {
            return Boolean(window.callsClient.getRemoteScreenTrack());
        });
    }

    async expectScreenSharedOnPopout() {
        await expect(this.page.locator('#screen-player')).toBeVisible();

        await this.page.waitForFunction(() => {
            const callsClient = window.opener ? window.opener.callsClient : window.callsClient;
            return Boolean(callsClient.getRemoteScreenTrack());
        });
    }

    // Waits until #screen-player is showing the share, not just mounted: it is
    // playing, has a decoded frame, and its playback time has moved.
    async expectScreenPlaying() {
        await this.page.waitForFunction(() => {
            const player = document.querySelector<HTMLVideoElement>('#screen-player');
            return Boolean(player && !player.paused && player.videoWidth > 0 && player.currentTime > 0);
        });
    }

    // surface is the widget or the expanded call window, which have their own camera controls.
    async toggleCamera(surface: CallSurface = 'widget') {
        const toggle = this.page.locator(`#calls-${surface}-camera-toggle`);
        await expect(toggle).toBeEnabled();
        const wasOn = (await toggle.getAttribute('aria-pressed')) === 'true';
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-pressed', String(!wasOn));
        await this.expectLocalCamera(!wasOn);
    }

    // Reads the client from the opener in the expanded call window, which shares the widget's connection.
    async expectLocalCamera(on: boolean) {
        await this.page.waitForFunction((expected) => {
            const callsClient = window.opener?.callsClient ?? window.callsClient;
            const publication = callsClient?.room?.localParticipant.getTrackPublication('camera');
            const published = Boolean(publication?.videoTrack) && !publication.isMuted;
            return callsClient?.isCameraEnabled() === expected && published === expected;
        }, on);
    }

    async expectRemoteCamera(on: boolean) {
        await this.page.waitForFunction((expected) => {
            const callsClient = window.opener?.callsClient ?? window.callsClient;
            const participants = Array.from(callsClient?.room?.remoteParticipants.values() ?? []) as any[];
            const live = participants.some((p) => {
                const publication = p.getTrackPublication('camera');
                return Boolean(publication?.isSubscribed && publication.videoTrack) && !publication.isMuted;
            });
            return live === expected;
        }, on);
    }

    // Tiles are named "<name>: <statuses>", and your own "<name> (you): <statuses>".
    widgetVideoTileOf(username: string, isSelf = false) {
        const name = isSelf ? `${username} \\(you\\)` : username;
        return this.page.getByTestId('calls-widget-media-area').getByRole('img', {name: new RegExp(`^${name}:`)});
    }

    // The frame size the receiver decodes, from WebRTC stats. 0x0 until the first frame arrives.
    async getRemoteVideoFrameSize(source: RemoteVideoSource): Promise<FrameSize> {
        return this.page.evaluate(async (trackSource) => {
            const callsClient = window.opener?.callsClient ?? window.callsClient;
            const participants = Array.from(callsClient?.room?.remoteParticipants.values() ?? []) as any[];
            for (const p of participants) {
                const receiver: RTCRtpReceiver | undefined = p.getTrackPublication(trackSource)?.videoTrack?.receiver;
                if (receiver) {
                    // eslint-disable-next-line no-await-in-loop
                    const stats = await receiver.getStats();
                    for (const report of stats.values()) {
                        if (report.type === 'inbound-rtp' && report.kind === 'video') {
                            return {width: report.frameWidth ?? 0, height: report.frameHeight ?? 0};
                        }
                    }
                }
            }
            return {width: 0, height: 0};
        }, source);
    }

    // What this page asks LiveKit for and what arrives, for a failure report.
    async describeRemoteVideo(source: RemoteVideoSource) {
        return this.page.evaluate(async (trackSource) => {
            const callsClient = window.opener?.callsClient ?? window.callsClient;
            const participants = Array.from(callsClient?.room?.remoteParticipants.values() ?? []) as any[];
            for (const p of participants) {
                const pub = p.getTrackPublication(trackSource);
                const receiver: RTCRtpReceiver | undefined = pub?.videoTrack?.receiver;
                if (!pub) {
                    continue;
                }
                const inbound = [];
                if (receiver) {
                    // eslint-disable-next-line no-await-in-loop
                    for (const r of (await receiver.getStats()).values()) {
                        if (r.type === 'inbound-rtp' && r.kind === 'video') {
                            inbound.push({frameWidth: r.frameWidth, frameHeight: r.frameHeight, framesPerSecond: r.framesPerSecond, bytesReceived: r.bytesReceived});
                        }
                    }
                }
                return {
                    requestedQuality: pub.videoQuality,
                    adaptiveStream: pub.videoTrack?.isAdaptiveStream ?? null,
                    adaptiveStreamDimensions: pub.videoDimensionsAdaptiveStream ?? null,
                    requestedDimensions: pub.requestedVideoDimensions ?? null,
                    subscriptionStatus: pub.subscriptionStatus,
                    dimensions: pub.dimensions,
                    simulcasted: pub.simulcasted,
                    inbound,
                };
            }
            return null;
        }, source);
    }

    // MM-69110: adaptiveStream sized the request from the widget's small preview and pinned the viewer
    // to the lowest simulcast layer. videoQuality alone reads HIGH even then, so check that no size
    // caps the request either. VideoQuality.HIGH is 2.
    async expectRemoteVideoQualityHigh(source: RemoteVideoSource) {
        await expect.poll(async () => {
            const remote = await this.describeRemoteVideo(source);
            return remote && {
                requestedQuality: remote.requestedQuality,
                adaptiveStream: remote.adaptiveStream,
                adaptiveStreamDimensions: remote.adaptiveStreamDimensions,
                requestedDimensions: remote.requestedDimensions,
            };
        }, {
            message: `${source} video is not requested at full size`,
        }).toEqual({requestedQuality: 2, adaptiveStream: false, adaptiveStreamDimensions: null, requestedDimensions: null});
    }

    // What this page encodes for its own track, per simulcast layer, with the browser's reason for any cut.
    async describeLocalVideo(source: RemoteVideoSource) {
        return this.page.evaluate(async (trackSource) => {
            const callsClient = window.opener?.callsClient ?? window.callsClient;
            const pub = callsClient?.room?.localParticipant.getTrackPublication(trackSource);
            const sender: RTCRtpSender | undefined = pub?.track?.sender;
            if (!sender) {
                return null;
            }
            const layers = [];
            let availableOutgoingBitrate;
            for (const r of (await sender.getStats()).values()) {
                if (r.type === 'outbound-rtp') {
                    layers.push({
                        rid: r.rid,
                        active: r.active,
                        frameWidth: r.frameWidth,
                        frameHeight: r.frameHeight,
                        framesPerSecond: r.framesPerSecond,
                        targetBitrate: r.targetBitrate,
                        qualityLimitationReason: r.qualityLimitationReason,
                        qualityLimitationDurations: r.qualityLimitationDurations,
                    });
                }
                if (r.type === 'candidate-pair' && r.nominated) {
                    availableOutgoingBitrate = r.availableOutgoingBitrate;
                }
            }
            return {encodings: sender.getParameters().encodings, layers, availableOutgoingBitrate};
        }, source);
    }

    // Polls rather than reading once: WebRTC starts below the target size and scales up as bandwidth estimation ramps.
    async expectRemoteVideoFrameSize(source: RemoteVideoSource, min: FrameSize) {
        await expectFrameSize(() => this.getRemoteVideoFrameSize(source), min, `received ${source} video`);
    }

    async expectVideoElementSize(video: Locator, min: FrameSize) {
        await expect(video).toBeVisible();
        await expectFrameSize(
            () => video.evaluate((el: HTMLVideoElement) => ({width: el.videoWidth, height: el.videoHeight})),
            min,
            'rendered video',
        );
    }

    async openRHSOnPopout() {
        if (!await this.page.getByTestId('rhs-participant-list').isVisible()) {
            await this.page.locator('#calls-popout-participants-button').click();
        }
        await expect(this.page.getByTestId('rhs-participant-list')).toBeVisible();
    }

    async closeRHSOnPopout() {
        if (await this.page.getByTestId('rhs-participant-list').isVisible()) {
            await this.page.locator('#calls-popout-participants-button').click();
        }
        await expect(this.page.getByTestId('rhs-participant-list')).toBeHidden();
    }

    async confirmLeaveFromMenuIfPresent() {
        const leaveItem = this.page.getByTestId('dropdownmenu').getByText('Leave call');

        await expect.poll(
            async () => {
                if (this.page.isClosed() || await this.page.evaluate(() => !window.callsClient || Boolean(window.callsClient.isDisconnected))) {
                    return true;
                }
                if (await leaveItem.isVisible()) {
                    await leaveItem.click({timeout: 2000}).catch(() => undefined);
                }
                return false;
            },
            {
                message: 'clicking the leave control did not disconnect the call',
                timeout: 10000,
            },
        ).toBe(true);
    }

    async leaveFromPopout() {
        await this.page.locator('#calls-popout-leave-button').click();
        await this.confirmLeaveFromMenuIfPresent();
    }

    async leaveFromWidget() {
        await this.page.locator('#calls-widget-leave-button').click();
        await this.confirmLeaveFromMenuIfPresent();
    }
}
