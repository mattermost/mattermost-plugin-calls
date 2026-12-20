// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel} from '@mattermost/types/channels';
import {CommandArgs} from '@mattermost/types/integrations';
import {PluginConfiguration} from '@mattermost/types/plugins/user_settings';
import {Post} from '@mattermost/types/posts';
import {GlobalState} from '@mattermost/types/store';
import {PluginSiteStatsHandler} from '@mattermost/types/store/plugin';
import {ActionFuncAsync} from 'mattermost-redux/types/actions';
import {Store as BaseStore} from 'redux';
import {ThunkDispatch} from 'redux-thunk';
import {RealNewPostMessageProps} from 'src/types/types';

export type Translations = {
    [key: string]: string;
};

export type NewPostMessageProps = {
    mentions: string[];
    team_id: string;
}

export type DesktopNotificationArgs = {
    title: string;
    body: string;
    silent: boolean;
    soundName: string;
    url: string;
    notify: boolean;
};

// Matches PhoneCallRequest in core's types/store/plugins.ts: a phone number
// picked from a user's profile, with the label and ID of the field it came from.
export type PhoneCallRequest = {
    number: string;
    userId: string;
    label: string;
    fieldId: string;
};

export interface PluginRegistry {
    registerPostTypeComponent(typeName: string, component: React.ElementType);

    registerReducer(reducer: Reducer);

    registerGlobalComponent(component: React.ElementType);

    registerRootComponent(component: React.ElementType);

    registerSidebarChannelLinkLabelComponent(component: React.ElementType);

    registerChannelToastComponent(component: React.ElementType);

    registerChannelHeaderButtonAction(component: React.ElementType, fn: (channel: Channel) => void);

    registerChannelHeaderMenuAction(component: React.ElementType, fn: (channelID: string) => void, shouldRender?: (state: GlobalState) => boolean);

    registerWebSocketEventHandler(evType: string, fn: (event: WebSocketEvent) => void);

    registerCustomRoute(route: string, component: React.ElementType);

    registerNeedsTeamRoute(route: string, component: React.ElementType);

    registerSlashCommandWillBePostedHook(hook: (message: string, args: CommandArgs) => SlashCommandWillBePostedReturn);

    // registerDesktopNotificationHook requires MM v8.1
    registerDesktopNotificationHook(hook: (post: Post, msgProps: RealNewPostMessageProps, channel: Channel, teamId: string, args: DesktopNotificationArgs) => Promise<{
        error?: string;
        args?: DesktopNotificationArgs;
    }>)

    // Always call this positionally. Core before 12.3 reads an object with keys it doesn't know as positional
    // arguments, which breaks its call button, while it drops positional arguments past the ones it knows.
    // From 12.3, core reads whether this client is connecting or in a call, whether a channel has a call, and whether
    // calls can run in a channel from this plugin's redux state, so the state keys it reads must keep their names.
    registerCallButtonAction(

        // Before 12.3 the header button and its menu row. From 12.3 core draws Calls' row itself.
        icon: React.ElementType,
        labels: React.ElementType,
        startCallAction: (channel: Channel) => void,

        // Before 12.3 the icon and text shown on mobile. Ignored from 12.3, where they only hold their positions.
        mobileIcon: React.ElementType,
        mobileLabel: React.ElementType,

        // Optional, needs a core build with phone call menus. When given, the call button
        // in a DM and the profile popover offer a phone call to each of the user's numbers.
        startPhoneCallAction?: (call: PhoneCallRequest) => void,

        // Optional, needs Mattermost v12.3+ Start call menu.
        getCallLink?: (channel: Channel) => string,
        callSettingsAction?: () => void,
    );

    unregisterComponent(componentID: string);

    unregisterPostTypeComponent(componentID: string);

    registerReconnectHandler(handler: () => void);

    unregisterReconnectHandler(handler: () => void);

    registerAdminConsoleCustomSetting(key: string, component: React.FunctionComponent<CustomComponentProps>, options?: { showTitle: boolean });

    registerTranslations(handler: (locale: string) => Translations | Promise<Translations>);

    registerFilePreviewComponent(overrideFn: (fi: FileInfo, post?: Post) => boolean, component: React.ElementType);

    registerSiteStatisticsHandler(handler: PluginSiteStatsHandler);

    registerAdminConsoleCustomSection(key: string, component: React.FunctionComponent<{ settingsList: ReactNode[]; }>);

    registerUserSettings(settings: PluginConfiguration);
}

export type SlashCommandWillBePostedReturn = { error: string } | { message: string, args: CommandArgs } | unknown;

export interface CustomComponentProps {
    id: string;
    label: string;
    helpText: JSX.Element | null;
    value: string;
    disabled: boolean;
    config?: Record<string, unknown>;
    license?: Record<string, unknown>;
    setByEnv: boolean;
    onChange: (id: string, value: string | boolean | number, confirm?: boolean, doSubmit?: boolean, warning?: boolean) => void;
    saveAction: () => Promise<unknown>;
    registerSaveAction: (saveAction: () => Promise<{} | {error: {message: string}}>) => void;
    unRegisterSaveAction: (saveAction: () => Promise<unknown>) => void;
    setSaveNeeded: () => void;
    cancelSubmit: () => void;
    showConfirm: boolean;
}

/**
 * Emulated Store type used in mattermost-webapp/mattermost-redux
 */
export type Store = BaseStore<GlobalState> & { dispatch: Dispatch }

// eslint-disable-next-line
export type Dispatch = ThunkDispatch<GlobalState, any, any>

export type ModalData<ModalProps> = {
    modalId: string;
    dialogProps?: Omit<ModalProps, 'onHide' | 'onExited'> & {onHide?: () => void; onExited?: () => void};
    dialogType: React.ElementType<ModalProps>;
}

export type WebAppUtils = {

    // @ts-ignore
    modals: { openModal, ModalIdentifiers },
    notificationSounds: { ring: (sound: string) => void, stopRing: () => void },
    sendDesktopNotificationToMe: (title: string, body: string, channel: Channel, teamId: string, silent: boolean, soundName: string, url: string) => (dispatch: DispatchFunc) => void,
    openUserSettings: (dialogProps: {activeTab: string, isContentProductSettings: boolean}) => ActionFuncAsync;
    browserHistory: ReturnType<typeof getHistory>;
};
