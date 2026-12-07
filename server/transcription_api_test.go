// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"encoding/gob"
	"io"
	"testing"
	"time"

	"github.com/mattermost/mattermost-plugin-calls/server/cluster"
	"github.com/mattermost/mattermost-plugin-calls/server/public"

	serverMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost-plugin-calls/server/interfaces"
	pluginMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost/server/public/plugin"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

// assertGobEncodable fails the test if payload can't be gob-encoded the way
// the plugin RPC client encodes API arguments. Importing the plugin package
// registers the same interface types (map[string]any, []any, ...) the server
// accepts.
func assertGobEncodable(t *testing.T, payload map[string]any) {
	t.Helper()
	assert.NoError(t, gob.NewEncoder(io.Discard).Encode(payload), "websocket payload must be gob-encodable")
}

func TestHandleTranscriptionJobTimeout(t *testing.T) {
	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}

	store, tearDown := NewTestStore(t)
	t.Cleanup(tearDown)

	p := &Plugin{
		MattermostPlugin:  plugin.MattermostPlugin{API: mockAPI},
		metrics:           mockMetrics,
		callsClusterLocks: map[string]*cluster.Mutex{},
		store:             store,
	}
	cfg := &configuration{}
	cfg.SetDefaults()
	cfg.EnableRecordings = model.NewPointer(true)
	cfg.EnableTranscriptions = model.NewPointer(true)
	p.configuration = cfg

	mockMetrics.On("IncStoreOp", mock.Anything).Maybe()
	mockMetrics.On("ObserveStoreMethodsTime", mock.Anything, mock.AnythingOfType("float64")).Maybe()
	mockMetrics.On("IncWebSocketEvent", mock.Anything, mock.Anything).Maybe()
	mockMetrics.On("ObserveAppHandlersTime", mock.Anything, mock.AnythingOfType("float64")).Maybe()
	mockMetrics.On("ObserveClusterMutexGrabTime", mock.Anything, mock.AnythingOfType("float64")).Maybe()
	mockMetrics.On("ObserveClusterMutexLockedTime", mock.Anything, mock.AnythingOfType("float64")).Maybe()
	mockAPI.On("KVSetWithOptions", mock.Anything, mock.Anything, mock.Anything).Return(true, nil).Maybe()
	mockAPI.On("KVDelete", mock.Anything).Return(nil).Maybe()
	for _, method := range []string{"LogDebug", "LogInfo", "LogWarn", "LogError"} {
		for n := 1; n <= 20; n++ {
			args := make([]any, n)
			for i := range args {
				args[i] = mock.Anything
			}
			mockAPI.On(method, args...).Maybe()
		}
	}

	// Payloads cross the plugin RPC boundary gob-encoded. A value gob can't
	// encode (e.g. a named type such as public.JobType inside an interface)
	// leaves a partial request on the connection and shuts it down for good
	// (MM-72745).
	var published []map[string]any
	mockAPI.On("PublishWebSocketEvent", wsEventCallJobState, mock.Anything, mock.Anything).Run(func(args mock.Arguments) {
		payload := args.Get(1).(map[string]any)
		assertGobEncodable(t, payload)
		published = append(published, payload)
	})

	channelID := model.NewId()
	call := &public.Call{
		ID:        model.NewId(),
		CreateAt:  time.Now().UnixMilli(),
		StartAt:   time.Now().UnixMilli(),
		ChannelID: channelID,
		OwnerID:   model.NewId(),
	}
	require.NoError(t, p.store.CreateCall(call))

	jobID := model.NewId()
	require.NoError(t, p.store.CreateCallJob(&public.CallJob{
		ID:        model.NewId(),
		CallID:    call.ID,
		Type:      public.JobTypeTranscribing,
		CreatorID: model.NewId(),
		InitAt:    time.Now().UnixMilli(),
		Props:     public.CallJobProps{JobID: jobID},
	}))

	p.handleTranscriptionJobTimeout(channelID, jobID)

	require.Len(t, published, 1)
	jobState, ok := published[0]["jobState"].(map[string]any)
	require.True(t, ok)
	require.Equal(t, string(public.JobTypeTranscribing), jobState["type"])
	require.Equal(t, "failed to start transcriber job: timed out waiting for bot to join call", jobState["err"])

	state, err := p.getCallState(channelID, true)
	require.NoError(t, err)
	require.Nil(t, state.Transcription, "the transcription job should no longer be active")
}
