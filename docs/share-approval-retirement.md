# Compatibility

Upgrade Desktop before updating the backend, including on self-hosted installations. Older Desktop builds with a conversation in the legacy “Ask me first” state can retry the removed status endpoint every five seconds after a 404. Update those clients to stop the retries.

The backend no longer lists, checks or decides computer share approvals under `/agent/devices/share-approvals`. Existing records and indexes in `agent_device_share_approvals` are left untouched. No database migration is required.

Current computer access grants, trust revocation, sign-in requests and tool approvals continue to work independently.
