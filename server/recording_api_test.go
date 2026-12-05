// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"net/http"
	"testing"

	"github.com/mattermost/mattermost-plugin-calls/server/cluster"
	"github.com/mattermost/mattermost-plugin-calls/server/db"
	"github.com/mattermost/mattermost-plugin-calls/server/public"
	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"

	serverMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost-plugin-calls/server/interfaces"
	pluginMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost/server/public/plugin"

	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

func TestStartRecordingJobRestartedWhileStarting(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}

	botUserID := model.NewId()

	p := &Plugin{
		MattermostPlugin: plugin.MattermostPlugin{
			API: mockAPI,
		},
		metrics: mockMetrics,
		botSession: &model.Session{
			UserId: botUserID,
		},
		callsClusterLocks: map[string]*cluster.Mutex{},
	}
	p.jobService = &jobService{
		ctx: p,
	}

	store, tearDown := NewTestStore(t)
	t.Cleanup(tearDown)
	p.store = store

	channelID := model.NewId()
	userID := model.NewId()
	call := &public.Call{
		ID:        model.NewId(),
		ChannelID: channelID,
		CreateAt:  45,
		StartAt:   45,
		OwnerID:   userID,
	}
	require.NoError(t, store.CreateCall(call))

	mockAPI.On("KVSetWithOptions", mock.Anything, mock.Anything, mock.Anything).Return(true, nil)
	mockAPI.On("KVDelete", "mutex_call_"+channelID).Return(nil)
	mockAPI.On("LogDebug", "creating cluster mutex for call",
		"origin", mock.AnythingOfType("string"), "channelID", channelID).Once()
	mockAPI.On("PublishWebSocketEvent", wsEventCallJobState, mock.Anything, mock.Anything)
	mockAPI.On("CreateSession", mock.Anything).Return(&model.Session{Token: model.NewId()}, nil).Once()
	mockMetrics.On("ObserveClusterMutexGrabTime", "mutex_call", mock.AnythingOfType("float64"))
	mockMetrics.On("ObserveClusterMutexLockedTime", "mutex_call", mock.AnythingOfType("float64"))
	mockMetrics.On("ObserveAppHandlersTime", mock.AnythingOfType("string"), mock.AnythingOfType("float64"))
	mockMetrics.On("IncWebSocketEvent", "out", wsEventCallJobState)

	// While the first start is waiting on the job service, the recording gets
	// stopped and a new one is started.
	var newRecID string
	mockAPI.On("GetConfig").Run(func(_ mock.Arguments) {
		jobs, err := store.GetActiveCallJobs(call.ID, db.GetCallJobOpts{FromWriter: true})
		require.NoError(t, err)
		firstRec := jobs[public.JobTypeRecording]
		require.NotNil(t, firstRec)
		firstRec.EndAt = model.GetMillis()
		require.NoError(t, store.UpdateCallJob(firstRec))

		newRecID = model.NewId()
		require.NoError(t, store.CreateCallJob(&public.CallJob{
			ID:        newRecID,
			CallID:    call.ID,
			Type:      public.JobTypeRecording,
			CreatorID: userID,
			InitAt:    model.GetMillis(),
		}))
	}).Return((*model.Config)(nil)).Once()

	state, err := p.lockCallReturnState(channelID)
	require.NoError(t, err)
	_, code, err := p.startRecordingJob(state, channelID, userID)
	p.unlockCall(channelID)
	require.Error(t, err)
	require.Equal(t, http.StatusForbidden, code)

	// The new recording must not be touched by the outcome of the first start.
	jobs, err := store.GetActiveCallJobs(call.ID, db.GetCallJobOpts{FromWriter: true})
	require.NoError(t, err)
	rec := jobs[public.JobTypeRecording]
	require.NotNil(t, rec)
	require.Equal(t, newRecID, rec.ID)
	require.Zero(t, rec.EndAt)
	require.Empty(t, rec.Props.JobID)
	require.Empty(t, rec.Props.Err)

	mockAPI.AssertExpectations(t)
}
