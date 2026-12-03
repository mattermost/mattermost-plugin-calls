// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {DateTime} from 'luxon';
import React, {ComponentProps} from 'react';
import {FormattedMessage, useIntl} from 'react-intl';
import {NavLink} from 'react-router-dom';
import {navigateToURL} from 'src/browser_routing';
import {
    ModalBody,
    ModalFooterContainer,
    ModalTitle,
    StyledModal,
} from 'src/components/admin_console_settings/common';
import HandsSvg from 'src/components/admin_console_settings/hands_svg';
import GenericModal from 'src/components/generic_modal';
import {VerticalSpacer} from 'src/components/shared';
import {pluginId} from 'src/manifest';

export const IDOnPremTrialSuccess = 'onprem_trial_success';
export const IDOnPremTrialError = 'onprem_trial_error';

type Props = Partial<ComponentProps<typeof GenericModal>>;

export const OnPremTrialSuccess = (modalProps: Props) => {
    const {formatMessage} = useIntl();

    // by default all licences last 30 days plus 8 hours.
    const trialEndDate = DateTime.now().plus({days: 30, hours: 8}).toLocaleString(DateTime.DATE_FULL);

    return (
        <StyledModal
            id={IDOnPremTrialSuccess}
            {...modalProps}
            confirmButtonText={formatMessage({defaultMessage: 'Set up call recordings'})}
            handleConfirm={() => navigateToURL(`/admin_console/plugins/plugin_${pluginId}`)}
            onHide={() => null}
        >
            <HandsSvg
                width={110}
                height={100}
            />
            <VerticalSpacer $size={32}/>
            <ModalTitle>
                <FormattedMessage
                    defaultMessage={'Your trial has started!{br}Explore the benefits of Enterprise'}
                    values={{br: <br/>}}
                />
            </ModalTitle>
            <VerticalSpacer $size={8}/>
            <ModalBody css={'text-align: left'}>
                <FormattedMessage
                    defaultMessage={'Welcome to your Mattermost Enterprise trial! It expires on {trialExpirationDate}. ' +
                        'You now have access to <recordingsDocsLink>Call recordings</recordingsDocsLink>,' +
                        '<rtcdDocsLink>RTCD services</rtcdDocsLink>, ' +
                        '<guestAccountsLink>guest accounts</guestAccountsLink>, ' +
                        '<autoComplianceReportsLink>automated compliance reports</autoComplianceReportsLink>, and ' +
                        '<mobileSecureNotificationsLink>mobile secure-ID push notifications</mobileSecureNotificationsLink>, ' +
                        'among many other features. ' +
                        'View all features in our <documentationLink>documentation</documentationLink>.'}
                    values={{
                        trialExpirationDate: trialEndDate,
                        recordingsDocsLink: (text: React.ReactNode) => (
                            <a
                                href='https://mattermost.com/pl/calls-deployment-recordings?utm_source=mattermost&utm_medium=in-product&utm_content=calls_start_trial_form_modal'
                                target='_blank'
                                rel='noreferrer'
                            >
                                {text}
                            </a>
                        ),
                        rtcdDocsLink: (text: React.ReactNode) => (
                            <a
                                href='https://mattermost.com/pl/calls-deployment-the-rtcd-service?utm_source=mattermost&utm_medium=in-product&utm_content=calls_start_trial_form_modal'
                                target='_blank'
                                rel='noreferrer'
                            >
                                {text}
                            </a>
                        ),
                        guestAccountsLink: (text: React.ReactNode) => (
                            <NavLink
                                to='/admin_console/authentication/guest_access'
                            >
                                {text}
                            </NavLink>
                        ),
                        autoComplianceReportsLink: (text: React.ReactNode) => (
                            <NavLink
                                to='/admin_console/compliance/export'
                            >
                                {text}
                            </NavLink>
                        ),
                        mobileSecureNotificationsLink: (text: React.ReactNode) => (
                            <NavLink
                                to='/admin_console/environment/push_notification_server'
                            >
                                {text}
                            </NavLink>
                        ),
                        documentationLink: (text: React.ReactNode) => (
                            <a
                                href='https://mattermost.com/pl/calls-deployment?utm_source=mattermost&utm_medium=in-product&utm_content=calls_start_trial_form_modal'
                                target='_blank'
                                rel='noreferrer'
                            >
                                {text}
                            </a>
                        ),
                    }}
                />
            </ModalBody>
        </StyledModal>
    );
};

export const OnPremTrialError = (modalProps: Props) => {
    const {formatMessage} = useIntl();

    return (
        <GenericModal
            id={IDOnPremTrialError}
            {...modalProps}
            confirmButtonText={formatMessage({defaultMessage: 'Okay'})}
            handleConfirm={() => null}
            onHide={() => null}
            components={{FooterContainer: ModalFooterContainer}}
        >
            <ModalTitle>
                <FormattedMessage defaultMessage={'Something went wrong!'}/>
            </ModalTitle>
            <VerticalSpacer $size={8}/>
            <ModalBody css={'text-align: center'}>
                <FormattedMessage
                    defaultMessage={'It looks like something went wrong with your Enterprise trial request. ' +
                        'You can try again later or <supportLink>contact Support</supportLink> if the error persists.'}
                    values={{
                        supportLink: (text: React.ReactNode) => (
                            <a
                                href='https://mattermost.com/support/'
                                target='_blank'
                                rel='noreferrer'
                            >
                                {text}
                            </a>
                        ),
                    }}
                />
            </ModalBody>
        </GenericModal>
    );
};
