// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/mattermost/mattermost-plugin-calls/server/cluster"
	"github.com/mattermost/mattermost-plugin-calls/server/enterprise"
	"github.com/mattermost/mattermost-plugin-calls/server/license"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/shared/i18n"
)

// jobSessionTTL matches the transcriber's own MaxDurationSec ceiling (2 × maxRecDurationMinutes).
const jobSessionTTL = time.Duration(maxRecDurationMinutes) * time.Minute * 2

func (p *Plugin) createBotSession() (*model.Session, error) {
	m, err := cluster.NewMutex(p.API, p.metrics, "ensure_bot", cluster.MutexConfig{})
	if err != nil {
		return nil, err
	}
	lockCtx, cancelCtx := context.WithTimeout(context.Background(), lockTimeout)
	defer cancelCtx()
	if err := m.Lock(lockCtx); err != nil {
		return nil, fmt.Errorf("failed to lock cluster mutex: %w", err)
	}
	defer m.Unlock()

	botID, err := p.API.EnsureBotUser(&model.Bot{
		Username:    "calls",
		DisplayName: "Calls",
		Description: "Calls Bot",
		OwnerId:     manifest.Id,
	})
	if err != nil {
		return nil, err
	}

	// Cache the bot user ID before creating the (per-node, possibly-lagging)
	// session so getBotID never depends on botSession being set. See botID in
	// plugin.go.
	p.botID = botID

	session, appErr := p.API.CreateSession(&model.Session{
		UserId:    botID,
		ExpiresAt: 0,
	})
	if appErr != nil {
		return nil, appErr
	}

	return session, nil
}

func (p *Plugin) createJobSession() (*model.Session, error) {
	session, appErr := p.API.CreateSession(&model.Session{
		UserId:    p.botSession.UserId,
		ExpiresAt: time.Now().Add(jobSessionTTL).UnixMilli(),
	})
	if appErr != nil {
		return nil, appErr
	}
	return session, nil
}

func (p *Plugin) OnActivate() (retErr error) {
	p.LogDebug("activating")

	if os.Getenv("MM_CALLS_DISABLE") == "true" {
		p.LogInfo("disable flag is set, exiting")
		return fmt.Errorf("disabled by environment flag")
	}

	if p.isCallsV1Enabled() {
		p.LogError(errCallsV1Enabled.Error())
		return errCallsV1Enabled
	}

	p.LogInfo("FIPS mode status", "fips_mode", fipsEnabled())

	bundlePath, err := p.API.GetBundlePath()
	if err != nil {
		return fmt.Errorf("failed to get bundle path: %w", err)
	}

	if err := i18n.TranslationsPreInit(filepath.Join(bundlePath, "assets/i18n")); err != nil {
		return fmt.Errorf("failed to load translation files: %w", err)
	}

	if err := p.initDB(); err != nil {
		p.LogError(err.Error())
		return err
	}
	defer func() {
		if retErr != nil {
			if err := p.store.Close(); err != nil {
				p.LogError("failed to close store", "err", err.Error())
			}
		}
	}()

	if err := p.importFromV1(); err != nil {
		p.LogError(err.Error())
		return err
	}

	p.licenseChecker = enterprise.NewLicenseChecker(p.API)

	if p.isSingleHandler() {
		if err := p.cleanUpState(); err != nil {
			p.LogError(err.Error())
			return err
		}
	}

	if err := p.registerCommands(); err != nil {
		p.LogError(err.Error())
		return err
	}

	status, appErr := p.API.GetPluginStatus(manifest.Id)
	if appErr != nil {
		p.LogError(appErr.Error())
		return appErr
	}

	if err := p.loadConfig(); err != nil {
		p.LogError(err.Error())
		return err
	}

	cfg := p.getConfiguration()
	if err := cfg.IsValid(); err != nil {
		p.LogError(err.Error())
		return err
	}

	// On Cloud installations we want calls enabled in all channels so we
	// override it since the plugin's default is now false.
	if license.IsCloud(p.API.GetLicense()) {
		cfg.DefaultEnabled = new(bool)
		*cfg.DefaultEnabled = true
		if err := p.setConfiguration(cfg); err != nil {
			err = fmt.Errorf("failed to set configuration: %w", err)
			p.LogError(err.Error())
			return err
		}
	}

	session, err := p.createBotSession()
	if err != nil {
		p.LogError(err.Error())
		return err
	}
	p.botSession = session

	if appErr := p.API.SetProfileImage(session.UserId, pluginIconData); appErr != nil {
		p.LogError(appErr.Error())
	}

	if p.licenseChecker.RecordingsAllowed() && cfg.recordingsEnabled() {
		go func() {
			if err := p.initJobService(); err != nil {
				err = fmt.Errorf("failed to initialize job service: %w", err)
				p.LogError(err.Error())
				return
			}
			p.LogDebug("job service initialized successfully")
		}()
	}

	// Validate LiveKit configuration
	if lkURL := cfg.getLiveKitURL(); lkURL != "" {
		p.LogDebug("LiveKit URL configured", "url", lkURL, "privateURL", cfg.getLiveKitPrivateURL())
	}

	p.nodeID = status.ClusterId

	p.publisherWg.Add(1)
	go p.roomMetadataPublisher()

	go p.reconciler()

	go p.runMetricsUpdateJob()

	p.sipTrunkActive.Store(true)
	p.reconcileSIPTrunkAsync()

	p.LogDebug("activated", "ClusterID", status.ClusterId)

	return nil
}

func (p *Plugin) OnDeactivate() error {
	p.LogDebug("deactivate")
	p.sipTrunkActive.Store(false)
	close(p.stopCh)

	// Pending no-answer timers have no call left to cancel once we're down.
	p.dmNoAnswerTimersMut.Lock()
	for _, t := range p.dmNoAnswerTimers {
		t.Stop()
	}
	p.dmNoAnswerTimers = nil
	p.dmNoAnswerTimersMut.Unlock()

	p.sipNoAnswerTimersMut.Lock()
	for _, entry := range p.sipNoAnswerTimers {
		entry.timer.Stop()
	}
	p.sipNoAnswerTimers = nil
	p.sipNoAnswerTimersMut.Unlock()

	// The publisher reads call state, so it has to be fully down before the store
	// closes. Closing stopCh cancels its cross-node lock wait and its LiveKit
	// request, so this normally returns at once. It can still block on a lock
	// held by another goroutine on this node, or on one in-flight query — both
	// bounded, the first by handlers not holding the call lock across network
	// calls and the second by the SQL settings' QueryTimeout.
	p.publisherWg.Wait()

	// cleanUpState ends any calls still active on this node and reads and writes
	// the store throughout, so it has to run before the store is closed below.
	if p.isSingleHandler() {
		if err := p.cleanUpState(); err != nil {
			p.LogError(err.Error())
		}
	}

	if err := p.store.Close(); err != nil {
		p.LogError(err.Error())
	}

	if err := p.unregisterCommands(); err != nil {
		p.LogError(err.Error())
	}

	if p.botSession != nil {
		if err := p.API.RevokeSession(p.botSession.Id); err != nil {
			p.LogError(err.Error())
		}
	}

	return nil
}
