// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {UserSessionState} from '@mattermost/calls-common/lib/types';
import {Channel} from '@mattermost/types/channels';
import {Post} from '@mattermost/types/posts';
import {EventEmitter} from 'events';
import {Duration} from 'luxon';
import {createIntl} from 'react-intl';
import type CallClient from 'src/clients/call';
import {STORAGE_CALLS_LOWER_HAND_ON_UNMUTE, STORAGE_CALLS_MIRROR_VIDEO} from 'src/constants';

import {flushLogsToAccumulated, getClientLogs} from './log';
import {pluginId, version as pluginVersion} from './manifest';
import {
    callStartedTimestampFn,
    desktopAcceptsPluginID,
    getCallPropsFromPost,
    getCallRecordingPropsFromPost,
    getCallsClient,
    getCallsWindow,
    getPlatformInfo,
    getScreenStream,
    getWebappUtils,
    hasLiveCallClient,
    isMobile,
    isNonDMChannel,
    listenToCallClient,
    logClientEnvironment,
    lowerHandOnUnmute,
    maxAttemptsReachedErr,
    mirrorSelfView,
    playSound,
    resyncLiveCallState,
    runWithRetry,
    selfFirstSortSessions,
    shouldRenderCallsIncoming,
    shouldRenderDesktopWidget,
    sleep,
    toHuman,
} from './utils';

describe('utils', () => {
    describe('shouldRenderDesktopWidget', () => {
        const testCases = [
            {
                description: 'equals',
                actual: '5.3.0',
                expected: true,
            },
            {
                description: 'greater',
                actual: '5.3.1',
                expected: true,
            },
            {
                description: 'lesser',
                actual: '5.2.9',
                expected: false,
            },
            {
                description: 'nightly build',
                actual: '5.3.0-nightly.20230124',
                expected: true,
            },
            {
                description: 'patch version',
                actual: '5.3.1',
                expected: true,
            },
            {
                description: 'major version',
                actual: '6.0.0',
                expected: true,
            },
            {
                description: 'complex',
                actual: '5.3.0-alpha.something+meta-data',
                expected: true,
            },
        ];

        testCases.forEach((testCase) => it(testCase.description, () => {
            window.desktop = {
                version: testCase.actual,
            };
            expect(shouldRenderDesktopWidget()).toEqual(testCase.expected);
            delete window.desktop;
        }));
    });

    describe('desktopAcceptsPluginID', () => {
        const testCases = [
            {description: 'no desktop', actual: undefined, expected: false},
            {description: 'older minor', actual: '6.3.5', expected: false},
            {description: 'older patch', actual: '6.4.1', expected: false},
            {description: 'equals', actual: '6.4.2', expected: true},
            {description: 'greater patch', actual: '6.4.3', expected: true},
            {description: 'greater minor', actual: '6.5.0', expected: true},
            {description: 'develop build', actual: '6.5.0-develop.1', expected: true},
            {description: 'greater major', actual: '7.0.0', expected: true},
        ];

        testCases.forEach((testCase) => it(testCase.description, () => {
            if (testCase.actual) {
                window.desktop = {version: testCase.actual};
            }
            expect(desktopAcceptsPluginID()).toEqual(testCase.expected);
            delete window.desktop;
        }));
    });

    describe('isMobile', () => {
        const testCases = [
            {
                description: 'iPhone',
                userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
                expected: true,
            },
            {
                description: 'Android',
                userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
                expected: true,
            },
            {
                description: 'desktop browser',
                userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
                expected: false,
            },
            {
                description: 'Desktop app',
                userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Mattermost/5.9.0 Chrome/124.0.0.0 Electron/30.0.0 Safari/537.36',
                expected: false,
            },
        ];

        testCases.forEach((testCase) => it(testCase.description, () => {
            const userAgentSpy = jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(testCase.userAgent);
            expect(isMobile()).toEqual(testCase.expected);
            userAgentSpy.mockRestore();
        }));
    });

    describe('toHuman from luxon duration', () => {
        const testCases = [
            {
                description: '0 seconds',
                input: Duration.fromMillis(0),
                expected: 'a few seconds',
            },
            {
                description: '0 seconds short',
                input: Duration.fromMillis(0),
                expected: 'a few seconds',
                opts: {unitDisplay: 'short'},
            },
            {
                description: '43 seconds',
                input: Duration.fromObject({seconds: 43}),
                expected: 'a few seconds',
            },
            {
                description: '44 seconds',
                input: Duration.fromObject({seconds: 44}),
                expected: '1 minute',
            },
            {
                description: '4 minutes, 45 seconds',
                input: Duration.fromObject({minutes: 4, seconds: 45}),
                expected: '4 minutes, 45 seconds',
            },
            {
                description: 'neg number = 0 sec',
                input: Duration.fromMillis(-23),
                expected: 'a few seconds',
            },
            {
                description: '3 hours, 1 minute',
                input: Duration.fromObject({hours: 3, minutes: 1, seconds: 59}),
                expected: '3 hours, 1 minute',
                smallestUnit: 'minutes',
            },
            {
                description: '1 hour, 59 seconds',
                input: Duration.fromObject({hours: 1, seconds: 59}),
                expected: '1 hour, 59 seconds',
            },
            {
                description: '1 hour',
                input: Duration.fromObject({hours: 1, minutes: 59, seconds: 59}),
                expected: '1 hour',
                smallestUnit: 'hours',
            },
        ];

        const intl = createIntl({locale: 'en-us'});

        testCases.forEach((testCase) => it(testCase.description, () => {
            expect(toHuman(intl, testCase.input, testCase.smallestUnit || 'seconds', testCase.opts || {})).toEqual(testCase.expected);
        }));
    });

    describe('callStartedTimestampFn', () => {
        const testCases = [
            {
                description: '0 seconds',
                input: Date.now(),
                expected: 'a few seconds ago',
            },
            {
                description: '43 seconds',
                input: Date.now() - (42.9 * 1000),
                expected: 'a few seconds ago',
            },
            {
                description: '44 seconds',
                input: Date.now() - (44 * 1000),
                expected: '1 minute ago',
            },
            {
                description: '1 minute',
                input: Date.now() - (1 * 60 * 1000),
                expected: '1 minute ago',
            },
            {
                description: '2 minutes',
                input: Date.now() - (2 * 60 * 1000),
                expected: '2 minutes ago',
            },
            {
                description: '59 minutes -> 59 minutes ago',
                input: Date.now() - Duration.fromObject({minutes: 59, seconds: 59}).toMillis(),
                expected: '59 minutes ago',
            },
            {
                description: '1 hour, 22 minutes -> 1 hour ago',
                input: Date.now() - Duration.fromObject({hours: 1, minutes: 22, seconds: 59}).toMillis(),
                expected: '1 hour ago',
            },
        ];

        const intl = createIntl({locale: 'en-us'});

        testCases.forEach((testCase) => it(testCase.description, () => {
            expect(callStartedTimestampFn(intl, testCase.input)).toEqual(testCase.expected);
        }));
    });

    describe('sleep', () => {
        test('500ms', async () => {
            const sleepTimeMs = 500;
            const toleranceMs = 10;
            const start = Date.now();
            await sleep(sleepTimeMs);
            expect(Date.now() - start).toBeGreaterThanOrEqual(sleepTimeMs - toleranceMs);
        });
    });

    describe('runWithRetry', () => {
        const failsN = (n: number) => {
            let failures = 0;
            return () => {
                if (failures === n) {
                    return 45;
                }
                failures++;
                throw new Error('request failed');
            };
        };

        test('single failure', async () => {
            expect(await runWithRetry(failsN(1))).toEqual(45);
        });

        test('multiple failures', async () => {
            expect(await runWithRetry(failsN(4))).toEqual(45);
        });

        test('with custom retry time', async () => {
            const start = Date.now();
            expect(await runWithRetry(failsN(1), 500)).toEqual(45);
            expect(Date.now() - start).toBeGreaterThan(500);
        });

        test('maximum attempts reached', async () => {
            await expect(runWithRetry(failsN(3), 10, 3)).rejects.toEqual(maxAttemptsReachedErr);
        });
    });

    describe('getCallPropsFromPost', () => {
        test('undefined props', () => {
            const post = {} as Post;

            const props = getCallPropsFromPost(post);

            expect(props.title).toBe('');
            expect(props.start_at).toBe(0);
            expect(props.end_at).toBe(0);
            expect(props.recordings).toStrictEqual({});
            expect(props.transcriptions).toStrictEqual({});
            expect(props.participants.length).toBe(0);
        });

        test('missing props', () => {
            const post = {
                props: {},
            } as Post;

            const props = getCallPropsFromPost(post);

            expect(props.title).toBe('');
            expect(props.start_at).toBe(0);
            expect(props.end_at).toBe(0);
            expect(props.recordings).toStrictEqual({});
            expect(props.transcriptions).toStrictEqual({});
            expect(props.participants.length).toBe(0);
        });

        test('invalid props', () => {
            const callProps = {
                title: {},
                start_at: 'invalid',
                end_at: [],
                recordings: null,
                transcriptions: 45,
                participants: 'invalid',
            };

            const post = {
                props: callProps as unknown,
            } as Post;

            const props = getCallPropsFromPost(post);

            expect(props.title).toBe('');
            expect(props.start_at).toBe(0);
            expect(props.end_at).toBe(0);
            expect(props.recordings).toStrictEqual({});
            expect(props.transcriptions).toStrictEqual({});
            expect(props.participants.length).toBe(0);
        });

        test('invalid job data', () => {
            const callProps = {
                recordings: {
                    recA: {
                        file_id: true,
                        post_id: null,
                        tr_id: 45,
                        rec_id: 45,
                    },
                    45: {
                    },
                    recB: {
                        file_id: 'recFileID',
                    },
                },
                transcriptions: {
                    trA: {
                        file_id: true,
                        post_id: null,
                        tr_id: 45,
                        rec_id: 45,
                    },
                    45: {
                    },
                    trB: {
                        file_id: 'trFileID',
                    },
                },
            };

            const post = {
                props: callProps as unknown,
            } as Post;

            const props = getCallPropsFromPost(post);

            expect(props.recordings).toStrictEqual({
                recA: {
                    file_id: '',
                    post_id: '',
                },
                45: {
                    file_id: '',
                    post_id: '',
                },
                recB: {
                    file_id: 'recFileID',
                    post_id: '',
                },
            });
            expect(props.transcriptions).toStrictEqual({
                trA: {
                    file_id: '',
                    post_id: '',
                },
                45: {
                    file_id: '',
                    post_id: '',
                },
                trB: {
                    file_id: 'trFileID',
                    post_id: '',
                },
            });
        });

        test('full props', () => {
            const callProps = {
                title: 'call title',
                start_at: 1000,
                end_at: 1045,
                recordings: {
                    recA: {
                        file_id: 'recAFileID',
                        post_id: 'recAPostID',
                        tr_id: 'trA',
                    },
                    recB: {
                        file_id: 'recBFileID',
                        post_id: 'recBPostID',
                        tr_id: 'trB',
                    },
                },
                transcriptions: {
                    trA: {
                        file_id: 'trAFileID',
                        post_id: 'trAPostID',
                        rec_id: 'recA',
                    },
                    trB: {
                        file_id: 'trBFileID',
                        post_id: 'trBPostID',
                        rec_id: 'recB',
                    },
                },
                participants: ['userA', 'userB'],
            };

            const post = {
                props: callProps as unknown,
            } as Post;

            const props = getCallPropsFromPost(post);

            expect(props.title).toBe(post.props.title);
            expect(props.start_at).toBe(post.props.start_at);
            expect(props.end_at).toBe(post.props.end_at);
            expect(props.recordings).toStrictEqual(post.props.recordings);
            expect(props.transcriptions).toStrictEqual(post.props.transcriptions);
            expect(props.participants).toBe(post.props.participants);
            expect(props.call_type).toBeUndefined();
            expect(props.phone_number).toBeUndefined();
        });

        test('phone call props', () => {
            const post = {
                props: {
                    call_type: 'phone',
                    phone_number: '+15551234567',
                    display_number: '(555) 123-4567',
                    display_label: 'Mobile',
                    target_user_id: 'userB',
                    cross_post_id: 'postB',
                    call_status: 'ended',
                },
            } as unknown as Post;

            const props = getCallPropsFromPost(post);

            expect(props.call_type).toBe('phone');
            expect(props.phone_number).toBe('+15551234567');
            expect(props.display_number).toBe('(555) 123-4567');
            expect(props.display_label).toBe('Mobile');
            expect(props.target_user_id).toBe('userB');
            expect(props.cross_post_id).toBe('postB');
            expect(props.call_status).toBe('ended');
        });

        test('invalid phone call props', () => {
            const post = {
                props: {
                    call_type: 42,
                    phone_number: '',
                    display_label: null,
                },
            } as unknown as Post;

            const props = getCallPropsFromPost(post);

            expect(props.call_type).toBeUndefined();
            expect(props.phone_number).toBeUndefined();
            expect(props.display_label).toBeUndefined();
        });
    });

    describe('getCallRecordingPropsFromPost', () => {
        test('undefined props', () => {
            const post = {} as Post;

            const props = getCallRecordingPropsFromPost(post);

            expect(props.call_post_id).toBe('');
            expect(props.recording_id).toBe('');
            expect(props.captions.length).toBe(0);
        });

        test('missing props', () => {
            const post = {
                props: {},
            } as Post;

            const props = getCallRecordingPropsFromPost(post);

            expect(props.call_post_id).toBe('');
            expect(props.recording_id).toBe('');
            expect(props.captions.length).toBe(0);
        });

        test('invalid props', () => {
            const recProps = {
                call_post_id: 45,
                recording_id: {},
                captions: 'invalid',
            };

            const post = {
                props: recProps as unknown,
            } as Post;

            const props = getCallRecordingPropsFromPost(post);

            expect(props.call_post_id).toBe('');
            expect(props.recording_id).toBe('');
            expect(props.captions.length).toBe(0);
        });

        test('full props', () => {
            const recProps = {
                call_post_id: 'callPostID',
                recording_id: 'recA',
                captions: [
                    {
                        file_id: 'trAFileID',
                        language: 'en',
                        title: 'en',
                    },
                ],
            };

            const post = {
                props: recProps as unknown,
            } as Post;

            const props = getCallRecordingPropsFromPost(post);

            expect(props.call_post_id).toBe(recProps.call_post_id);
            expect(props.recording_id).toBe(recProps.recording_id);
            expect(props.captions).toBe(recProps.captions);
        });
    });

    describe('getCallsWindow', () => {
        test('basic', () => {
            const win = getCallsWindow();
            expect(win).toBe(window);
        });

        test('opener', () => {
            window.opener = {
                callsClient: true,
            };

            const win = getCallsWindow();
            expect(win).toBe(window.opener);
        });

        test('permission error on opener', () => {
            Object.defineProperty(window, 'opener', {
                get() {
                    throw new Error('Permission denied to access property "window"');
                },
            });

            const win = getCallsWindow();
            expect(win).toBe(window);

            delete window.opener;
        });
    });

    describe('getCallsClient', () => {
        test('undefined', () => {
            const callsClient = getCallsClient();
            expect(callsClient).toBeUndefined();
        });

        test('window.callsClient defined', () => {
            window.callsClient = {
                channelID: 'channelID',
            } as CallClient;
            const callsClient = getCallsClient();
            expect(callsClient).toEqual(window.callsClient);
        });

        test('window.opener.callsClient defined', () => {
            global.window.opener = {
                callsClient: {
                    channelID: 'channelID',
                } as CallClient,
            };
            const callsClient = getCallsClient();
            expect(callsClient).toEqual(window.opener.callsClient);
            delete global.window.opener;
        });
    });

    describe('hasLiveCallClient', () => {
        beforeEach(() => {
            delete window.callsClient;
            delete global.window.opener;
        });
        afterEach(() => {
            delete window.callsClient;
            delete global.window.opener;
        });

        test('no client: false', () => {
            expect(hasLiveCallClient('channelID')).toBe(false);
        });

        test('own client, channel matches: true', () => {
            window.callsClient = {channelID: 'channelID'} as CallClient;
            expect(hasLiveCallClient('channelID')).toBe(true);
        });

        test('own client, channel differs: false', () => {
            window.callsClient = {channelID: 'other-channel'} as CallClient;
            expect(hasLiveCallClient('channelID')).toBe(false);
        });

        test('popout (opener client), channel matches: true', () => {
            global.window.opener = {
                callsClient: {channelID: 'channelID'} as CallClient,
            };
            expect(hasLiveCallClient('channelID')).toBe(true);
        });
    });

    describe('resyncLiveCallState', () => {
        beforeEach(() => {
            delete window.callsClient;
        });
        afterEach(() => {
            delete window.callsClient;
        });

        test('re-syncs the client of the call in the channel', () => {
            const reSyncMuteAndHandState = jest.fn();
            window.callsClient = {channelID: 'channelID', reSyncMuteAndHandState} as unknown as CallClient;

            resyncLiveCallState('channelID');

            expect(reSyncMuteAndHandState).toHaveBeenCalledTimes(1);
        });

        test('does nothing for another channel or without a client', () => {
            const reSyncMuteAndHandState = jest.fn();
            window.callsClient = {channelID: 'other-channel', reSyncMuteAndHandState} as unknown as CallClient;

            resyncLiveCallState('channelID');
            delete window.callsClient;
            resyncLiveCallState('channelID');

            expect(reSyncMuteAndHandState).not.toHaveBeenCalled();
        });
    });

    describe('getWebappUtils', () => {
        test('undefined', () => {
            const utils = getWebappUtils();
            expect(utils).toBeUndefined();
        });

        test('window.WebappUtils defined', () => {
            // @ts-ignore
            global.window.WebappUtils = {};
            const utils = getWebappUtils();
            expect(utils).toEqual(window.WebappUtils);
        });

        test('window.opener.WebappUtils defined', () => {
            global.window.opener = {
                WebappUtils: {},
            };
            const utils = getWebappUtils();
            expect(utils).toEqual(window.opener.WebappUtils);
            delete global.window.opener;
        });
    });

    describe('shouldRenderCallsIncoming', () => {
        test('should render', () => {
            expect(shouldRenderCallsIncoming()).toBe(true);
        });

        test('window.opener', () => {
            global.window.opener = {};
            expect(shouldRenderCallsIncoming()).toBe(true);
            delete global.window.opener;
        });

        test('desktop expanded view', () => {
            window.history.pushState({}, '', `/plugins/${pluginId}/expanded/channelID`);
            window.desktop = {};
            expect(shouldRenderCallsIncoming()).toBe(false);
            delete window.desktop;
            window.history.pushState({}, '', '/');
        });
    });

    describe('selfFirstSortSessions', () => {
        const selfID = 'self-user-id';
        const otherID = 'other-user-id';

        const session = (userID: string, state = {}) => ({
            session_id: `${userID}-session`,
            user_id: userID,
            ...state,
        }) as UserSessionState;

        test('should place the current user first', () => {
            const sessions = [session(otherID), session(selfID)];

            expect(sessions.sort(selfFirstSortSessions(selfID)).map((s) => s.user_id)).toEqual([selfID, otherID]);
        });

        test('should keep the current user first regardless of speaking state', () => {
            const sessions = [
                session(selfID),
                session(otherID, {unmuted: true, voice: true, raised_hand: 1234}),
            ];

            expect(sessions.sort(selfFirstSortSessions(selfID)).map((s) => s.user_id)).toEqual([selfID, otherID]);
        });

        test('should preserve the incoming order of sessions that are not the current user', () => {
            const sessions = [session('a-user-id'), session('b-user-id'), session(selfID)];

            expect(sessions.sort(selfFirstSortSessions(selfID)).map((s) => s.user_id)).toEqual([selfID, 'a-user-id', 'b-user-id']);
        });
    });

    describe('getPlatformInfo', () => {
        const originalNavigator = window.navigator;
        beforeEach(() => {
        // Create a mock navigator object
            Object.defineProperty(window, 'navigator', {
                value: {
                    userAgent: '',
                    platform: '',
                },
                writable: true,
            });
        });

        afterEach(() => {
        // Restore the original navigator
            Object.defineProperty(window, 'navigator', {
                value: originalNavigator,
                writable: true,
            });
        });

        const platformTestCases = [
            {
                name: 'Windows using platform',
                platform: 'Win32',
                userAgent: '',
                expectedPlatform: 'Windows',
            },
            {
                name: 'MacOS using platform',
                platform: 'MacIntel',
                userAgent: '',
                expectedPlatform: 'MacOS',
            },
            {
                name: 'Linux using platform',
                platform: 'Linux x86_64',
                userAgent: '',
                expectedPlatform: 'Linux',
            },
            {
                name: 'Windows using userAgent',
                platform: '',
                userAgent: 'Mozilla/5.0 (Windows NT 10.0)',
                expectedPlatform: 'Windows',
            },
            {
                name: 'MacOS using userAgent',
                platform: '',
                userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
                expectedPlatform: 'MacOS',
            },
            {
                name: 'Linux using userAgent',
                platform: '',
                userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
                expectedPlatform: 'Linux',
            },
            {
                name: 'Unknown Platform',
                platform: '',
                userAgent: 'Some Unknown Platform',
                expectedPlatform: 'Unknown',
            },
        ];

        test.each(platformTestCases)(
            'should detect $name',
            ({platform, userAgent, expectedPlatform}) => {
                // @ts-expect-error we can override the platform in tests
                window.navigator.platform = platform;

                // @ts-expect-error we can override the userAgent in tests
                window.navigator.userAgent = userAgent;
                expect(getPlatformInfo()).toBe(expectedPlatform);
            },
        );
    });

    describe('logClientEnvironment', () => {
        const originalNavigator = window.navigator;
        const desktopUA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Mattermost/5.13.0 Chrome/138.0.0.0 Electron/37.2.0 Safari/537.36';
        const firefoxUA = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

        const setNavigator = (nav: Record<string, unknown>) => {
            Object.defineProperty(window, 'navigator', {
                value: {
                    platform: '',
                    languages: ['en-US'],
                    language: 'en-US',
                    hardwareConcurrency: 8,
                    ...nav,
                },
                writable: true,
            });
        };

        const logEnvironment = async () => {
            await logClientEnvironment();
            await sleep(0);
            flushLogsToAccumulated();
            return getClientLogs();
        };

        beforeEach(() => {
            jest.spyOn(console, 'info').mockImplementation();
            flushLogsToAccumulated();
            window.sessionStorage.clear();
            window.localStorage.clear();
        });

        afterEach(() => {
            jest.restoreAllMocks();
            delete window.desktop;
            Object.defineProperty(window, 'navigator', {
                value: originalNavigator,
                writable: true,
            });
        });

        test('logs desktop app environment, plugin version, mic permission and high-entropy platform hints', async () => {
            window.desktop = {version: '5.13.0'};
            setNavigator({
                userAgent: desktopUA,
                platform: 'MacIntel',
                hardwareConcurrency: 10,
                languages: ['de-DE', 'en-US'],
                permissions: {query: jest.fn().mockResolvedValue({state: 'denied'})},
                userAgentData: {
                    getHighEntropyValues: jest.fn().mockResolvedValue({platformVersion: '15.5.0', architecture: 'arm', bitness: '64'}),
                },
            });

            const logs = await logEnvironment();

            expect(logs).toContain(`client environment: ua="${desktopUA}" platform=MacOS desktopApp=true desktopVersion=5.13.0 pluginVersion=${pluginVersion} language=de-DE cores=10 micPermission=denied\n`);
            expect(logs).toContain('client platform hints: platformVersion=15.5.0 architecture=arm bitness=64\n');
            expect(logs.indexOf('client environment:')).toBeLessThan(logs.indexOf('client platform hints:'));
        });

        test('logs browser environment with unknown mic permission when the query is unsupported', async () => {
            setNavigator({
                userAgent: firefoxUA,
                platform: 'Linux x86_64',
                permissions: {query: jest.fn().mockRejectedValue(new TypeError("'microphone' is not a valid value for name"))},
            });

            const logs = await logEnvironment();

            expect(logs).toContain(`client environment: ua="${firefoxUA}" platform=Linux desktopApp=false desktopVersion=n/a pluginVersion=${pluginVersion} language=en-US cores=8 micPermission=unknown\n`);
            expect(logs).not.toContain('client platform hints');
            expect(logs).not.toMatch(/^error/m);
        });

        test('logs unknown mic permission and falls back to navigator.language when APIs are missing', async () => {
            setNavigator({userAgent: firefoxUA, languages: undefined, language: 'fr-FR'});

            const logs = await logEnvironment();

            expect(logs).toContain('language=fr-FR cores=8 micPermission=unknown\n');
        });

        test('does not wait for platform hints before returning', async () => {
            setNavigator({
                userAgent: desktopUA,
                permissions: {query: jest.fn().mockResolvedValue({state: 'prompt'})},
                userAgentData: {getHighEntropyValues: jest.fn().mockReturnValue(new Promise(() => {}))},
            });

            const logs = await logEnvironment();

            expect(logs).toContain('micPermission=prompt\n');
            expect(logs).not.toContain('client platform hints');
        });

        test('omits platform hints without logging an error when they cannot be retrieved', async () => {
            setNavigator({
                userAgent: desktopUA,
                permissions: {query: jest.fn().mockResolvedValue({state: 'granted'})},
                userAgentData: {getHighEntropyValues: jest.fn().mockRejectedValue(new Error('NotAllowedError'))},
            });

            const logs = await logEnvironment();

            expect(logs).toContain('micPermission=granted\n');
            expect(logs).not.toContain('client platform hints');
            expect(logs).not.toMatch(/^error/m);
        });
    });

    describe('getScreenStream', () => {
        const getDisplayMedia = jest.fn();

        beforeAll(() => {
            Object.defineProperty(navigator, 'mediaDevices', {
                value: {getDisplayMedia},
                configurable: true,
                writable: true,
            });
        });

        beforeEach(() => {
            getDisplayMedia.mockReset().mockResolvedValue({getVideoTracks: () => [], getAudioTracks: () => []});
        });

        test('captures shared audio without voice processing or the call\'s own audio', async () => {
            await getScreenStream('', true);

            expect(getDisplayMedia).toHaveBeenCalledWith({
                video: true,
                audio: expect.objectContaining({
                    echoCancellation: false,
                    noiseSuppression: false,
                    autoGainControl: false,
                    voiceIsolation: false,
                    restrictOwnAudio: true,
                }),
            });
        });

        test('requests no audio when sharing without audio', async () => {
            await getScreenStream('', false);

            expect(getDisplayMedia).toHaveBeenCalledWith({video: true, audio: false});
        });

        test('the desktop app re-throws a denied capture so the caller can show the permission warning', async () => {
            const denied = Object.assign(new Error('Permission denied'), {name: 'NotAllowedError'});
            const getUserMedia = jest.fn().mockRejectedValue(denied);
            Object.defineProperty(navigator, 'mediaDevices', {
                value: {getDisplayMedia, getUserMedia},
                configurable: true,
                writable: true,
            });
            window.desktop = {version: '5.13.0'};

            try {
                await expect(getScreenStream('screen:1:0', false)).rejects.toBe(denied);
            } finally {
                delete window.desktop;
                Object.defineProperty(navigator, 'mediaDevices', {
                    value: {getDisplayMedia},
                    configurable: true,
                    writable: true,
                });
            }
        });
    });
});

describe('mirrorSelfView', () => {
    afterEach(() => {
        window.localStorage.removeItem(STORAGE_CALLS_MIRROR_VIDEO);
    });

    test.each([
        ['unset', null, true],
        ['on', 'on', true],
        ['off', 'off', false],
    ])('is %s -> %s', (_, stored, expected) => {
        if (stored) {
            window.localStorage.setItem(STORAGE_CALLS_MIRROR_VIDEO, stored);
        }

        expect(mirrorSelfView()).toBe(expected);
    });
});

describe('lowerHandOnUnmute', () => {
    afterEach(() => {
        window.localStorage.removeItem(STORAGE_CALLS_LOWER_HAND_ON_UNMUTE);
    });

    test('defaults to on when unset', () => {
        expect(lowerHandOnUnmute()).toBe(true);
    });

    test('is off only when explicitly set to off', () => {
        window.localStorage.setItem(STORAGE_CALLS_LOWER_HAND_ON_UNMUTE, 'off');
        expect(lowerHandOnUnmute()).toBe(false);

        window.localStorage.setItem(STORAGE_CALLS_LOWER_HAND_ON_UNMUTE, 'on');
        expect(lowerHandOnUnmute()).toBe(true);
    });
});

describe('playSound', () => {
    const originalAudio = window.Audio;

    afterEach(() => {
        window.Audio = originalAudio;
    });

    test('logs a sound the browser blocked instead of leaving the rejection unhandled', async () => {
        const play = jest.fn().mockRejectedValue(new DOMException('blocked', 'NotAllowedError'));
        window.Audio = jest.fn(() => ({play, remove: jest.fn()})) as unknown as typeof Audio;

        playSound('join_self');
        await Promise.resolve();
        await Promise.resolve();
        flushLogsToAccumulated();

        expect(play).toHaveBeenCalled();
        expect(getClientLogs()).toContain('sound join_self not played');
    });
});

describe('isNonDMChannel', () => {
    test.each([
        ['a group message', 'G', true],
        ['a public channel', 'O', true],
        ['a private channel', 'P', true],
        ['a DM', 'D', false],
    ])('in %s', (_, type, expected) => {
        expect(isNonDMChannel({id: 'c', type} as Channel)).toBe(expected);
    });

    test('is false while the channel is unknown, so an unloaded DM keeps DM video', () => {
        expect(isNonDMChannel(undefined)).toBe(false);
    });
});

describe('listenToCallClient', () => {
    const makeClient = () => new EventEmitter() as unknown as CallClient;

    test('listens until the returned function runs', () => {
        const client = makeClient();
        const listener = jest.fn();

        const stop = listenToCallClient(client, 'event', listener);
        client.emit('event', 'arg');
        stop();
        client.emit('event', 'arg');

        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith('arg');
    });

    test('stops listening when the page goes, as when a popped-out window closes', () => {
        const client = makeClient();
        const listener = jest.fn();
        listenToCallClient(client, 'event', listener);

        window.dispatchEvent(new Event('pagehide'));
        client.emit('event');

        expect(listener).not.toHaveBeenCalled();
        expect(client.listenerCount('event')).toBe(0);
    });
});
