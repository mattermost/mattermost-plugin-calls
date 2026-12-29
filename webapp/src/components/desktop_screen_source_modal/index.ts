// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {GlobalState} from '@mattermost/types/store';
import {connect} from 'react-redux';
import {bindActionCreators, Dispatch} from 'redux';

import {hideScreenSourceModal} from '../../actions';
import {screenSourceModal} from '../../selectors';
import DesktopScreenSourceModal from './desktop_screen_source_modal';

const mapStateToProps = (state: GlobalState) => {
    return {
        show: screenSourceModal(state),
    };
};

const mapDispatchToProps = (dispatch: Dispatch) => bindActionCreators({
    hideScreenSourceModal,
}, dispatch);

export default connect(mapStateToProps, mapDispatchToProps)(DesktopScreenSourceModal);
