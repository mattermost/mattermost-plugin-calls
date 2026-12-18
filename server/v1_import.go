// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"errors"
	"fmt"
	"strings"
)

const (
	callsV1PluginID = "com.mattermost.calls"
	v1ImportedKey   = "v1_imported"
)

var errCallsV1Enabled = errors.New("calls v1 (" + callsV1PluginID + ") is enabled: disable it before enabling calls v2")

// isCallsV1Enabled checks that v1 is installed too, since the server enables
// com.mattermost.calls by default whether or not it is installed.
func (p *Plugin) isCallsV1Enabled() bool {
	cfg := p.API.GetConfig()
	if cfg == nil {
		return false
	}
	state, ok := cfg.PluginSettings.PluginStates[callsV1PluginID]
	if !ok || state == nil || !state.Enable {
		return false
	}
	_, appErr := p.API.GetPluginStatus(callsV1PluginID)
	return appErr == nil
}

// importFromV1 runs once, on the first activation of v2, so that switching from
// v1 keeps the admin's settings and the job service registration.
func (p *Plugin) importFromV1() error {
	imported, err := p.KVGet(v1ImportedKey, true)
	if err != nil {
		return fmt.Errorf("failed to get v1 import marker: %w", err)
	}
	if len(imported) > 0 {
		return nil
	}

	if err := p.importV1Settings(); err != nil {
		return fmt.Errorf("failed to import v1 settings: %w", err)
	}

	if err := p.importV1JobServiceConfig(); err != nil {
		return fmt.Errorf("failed to import v1 job service config: %w", err)
	}

	if appErr := p.API.KVSet(v1ImportedKey, []byte("true")); appErr != nil {
		return fmt.Errorf("failed to set v1 import marker: %w", appErr)
	}

	return nil
}

// importV1Settings copies the v1 settings that v2 also declares, without
// overwriting anything already set for v2.
func (p *Plugin) importV1Settings() error {
	cfg := p.API.GetConfig()
	if cfg == nil {
		return nil
	}

	v1Settings := cfg.PluginSettings.Plugins[callsV1PluginID]
	if len(v1Settings) == 0 {
		return nil
	}

	known := map[string]bool{}
	if schema := manifest.SettingsSchema; schema != nil {
		settings := schema.Settings
		for _, section := range schema.Sections {
			settings = append(settings, section.Settings...)
		}
		for _, s := range settings {
			if s.Key != "" {
				known[strings.ToLower(s.Key)] = true
			}
		}
	}

	v2Settings := map[string]any{}
	for k, v := range cfg.PluginSettings.Plugins[manifest.Id] {
		v2Settings[strings.ToLower(k)] = v
	}

	var imported []string
	for k, v := range v1Settings {
		key := strings.ToLower(k)
		if !known[key] {
			continue
		}
		if _, ok := v2Settings[key]; ok {
			continue
		}
		v2Settings[key] = v
		imported = append(imported, key)
	}

	if len(imported) == 0 {
		return nil
	}

	if appErr := p.API.SavePluginConfig(v2Settings); appErr != nil {
		return appErr
	}

	p.LogInfo("imported calls v1 settings", "keys", strings.Join(imported, ","))

	return nil
}

// importV1JobServiceConfig reuses the v1 job service credentials. The client ID
// defaults to the server's diagnostic ID, so registering again would be rejected
// by calls-offloader as already registered.
func (p *Plugin) importV1JobServiceConfig() error {
	data, err := p.KVGet(jobServiceConfigKey, true)
	if err != nil {
		return err
	}
	if len(data) > 0 {
		return nil
	}

	v1Data, err := p.store.KVGet(callsV1PluginID, jobServiceConfigKey, true)
	if err != nil {
		return err
	}
	if len(v1Data) == 0 {
		return nil
	}

	if appErr := p.API.KVSet(jobServiceConfigKey, v1Data); appErr != nil {
		return appErr
	}

	p.LogInfo("imported calls v1 job service config")

	return nil
}
