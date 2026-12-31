{{/*
The backend's environment as a YAML list. backend.yaml drops any entry that
backend.extraEnv names, so an operator can replace one without a duplicate.
Order matters: $(VAR) references only see variables listed before them.
*/}}
{{- define "nuphos.backendEnv" -}}
{{- $secret := include "nuphos.secretName" . -}}
{{- $redis := include "nuphos.redisSource" . -}}
{{- $backendUrl := include "nuphos.backendUrl" . -}}
{{- $storageUrl := include "nuphos.storageUrl" . -}}
{{- /* The backend reaches storage at its in-cluster address; clients get URLs signed for storage.url. */}}
{{- $storageEndpoint := .Values.storage.endpoint | default (ternary (printf "http://%s-rustfs:9000" (include "nuphos.fullname" .)) $storageUrl .Values.storage.enabled) -}}
- name: NODE_ENV
  value: production
- name: PORT
  value: '3000'
- name: TERMINATION_GRACE_SECONDS
  value: {{ .Values.backend.terminationGracePeriodSeconds | quote }}
- name: POD_NAMESPACE
  valueFrom:
    fieldRef:
      fieldPath: metadata.namespace
- name: NODE_NAME
  valueFrom:
    fieldRef:
      fieldPath: spec.nodeName
{{- if .Values.mongo.enabled }}
- name: MONGO_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: MONGO_PASSWORD
- name: MONGODB_URI
  value: mongodb://nuphos:$(MONGO_PASSWORD)@{{ include "nuphos.mongoHost" . }}:27017/nuphos?authSource=admin&replicaSet=rs0&directConnection=true
{{- else if .Values.mongo.external.uriSecret.name }}
- name: MONGODB_URI
  valueFrom:
    secretKeyRef:
      name: {{ .Values.mongo.external.uriSecret.name }}
      key: {{ .Values.mongo.external.uriSecret.key }}
{{- end }}
- name: MONGODB_DB
  value: {{ .Values.mongo.database | quote }}
- name: CLIENT_IP_SOURCE
  value: {{ .Values.backend.clientIpSource | quote }}
- name: NUPHOS_JWT_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: NUPHOS_JWT_SECRET
- name: NUPHOS_AUTH_BASE_URL
  value: {{ $backendUrl }}
- name: NUPHOS_BACKEND_URL
  value: {{ $backendUrl }}
- name: NUPHOS_PUBLIC_BACKEND_URL
  value: {{ $backendUrl }}
# Optional: without both, email sign-in is off and `nuphos-admin` issues codes.
- name: RESEND_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: RESEND_API_KEY
      optional: true
- name: NUPHOS_EMAIL_FROM
  value: {{ .Values.email.from | quote }}
# Optional: without both, sign-in offers no Google button.
- name: GOOGLE_OAUTH_CLIENT_ID
  value: {{ .Values.google.clientId | quote }}
- name: GOOGLE_OAUTH_CLIENT_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: GOOGLE_OAUTH_CLIENT_SECRET
      optional: true
# Optional: without issuer, client id and secret, sign-in offers no OIDC button.
- name: OIDC_ISSUER
  value: {{ .Values.oidc.issuer | quote }}
- name: OIDC_CLIENT_ID
  value: {{ .Values.oidc.clientId | quote }}
- name: OIDC_DISPLAY_NAME
  value: {{ .Values.oidc.name | quote }}
- name: OIDC_CLIENT_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: OIDC_CLIENT_SECRET
      optional: true
# Optional: without a key, live voice calls are off.
- name: GEMINI_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: GEMINI_API_KEY
      optional: true
- name: VOICE_CALL_MONTHLY_MINUTES
  value: {{ .Values.voice.monthlyMinutes | toString | quote }}
# Optional: without a key, voice input in the mobile apps is off.
- name: OPENAI_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: OPENAI_API_KEY
      optional: true
# Optional: without STUN or TURN servers, desktops stay on the WebSocket stream.
- name: WEBRTC_STUN_URLS
  value: {{ join "," .Values.webrtc.stunUrls | quote }}
- name: WEBRTC_TURN_URLS
  value: {{ join "," .Values.webrtc.turnUrls | quote }}
- name: WEBRTC_TURN_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: WEBRTC_TURN_SECRET
      optional: true
- name: WEBRTC_TURN_TTL_SECONDS
  value: {{ .Values.webrtc.turnTtlSeconds | toString | quote }}
# Cron triggers, background thread queues, journal sealing and more than one
# replica need Redis, which ATLAS_REDIS_URL turns on; without it they are off.
{{- if eq $redis "valkey" }}
- name: REDIS_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: REDIS_PASSWORD
# The URL carries the password, so it has to be URL-safe.
- name: ATLAS_REDIS_URL
  value: {{ printf "redis://:$(REDIS_PASSWORD)@%s-valkey:6379/0" (include "nuphos.fullname" .) }}
{{- else if eq $redis "urlSecret" }}
- name: ATLAS_REDIS_URL
  valueFrom:
    secretKeyRef:
      name: {{ .Values.redis.urlSecret.name }}
      key: {{ .Values.redis.urlSecret.key }}
{{- end }}
- name: STORAGE_SECRET_KEY
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: STORAGE_SECRET_KEY
{{- $buckets := .Values.storage.buckets }}
{{- /* The three consumers name their settings a little differently. */}}
{{- range list
  (dict "bucketVar" "NUPHOS_FILE_TRANSFER_S3_BUCKET" "s3" "NUPHOS_FILE_TRANSFER_S3" "keys" "NUPHOS_FILE_TRANSFER_S3" "bucket" $buckets.fileTransfers)
  (dict "bucketVar" "ATLAS_SKILLS_BUCKET" "s3" "ATLAS_SKILLS_S3" "keys" "ATLAS_SKILLS_S3" "bucket" $buckets.skills)
  (dict "bucketVar" "JOURNAL_S3_BUCKET" "s3" "JOURNAL_S3" "keys" "JOURNAL_AWS" "bucket" $buckets.journal) }}
{{- $s3 := .s3 }}
{{- $keys := .keys }}
- name: {{ .bucketVar }}
  value: {{ .bucket | quote }}
- name: {{ $s3 }}_REGION
  value: {{ $.Values.storage.region | quote }}
{{- with $storageEndpoint }}
- name: {{ $s3 }}_ENDPOINT
  value: {{ . }}
{{- end }}
{{- if eq $s3 "NUPHOS_FILE_TRANSFER_S3" }}
- name: NUPHOS_FILE_TRANSFER_S3_PUBLIC_ENDPOINT
  value: {{ $storageUrl }}
{{- end }}
- name: {{ $keys }}_ACCESS_KEY_ID
  value: {{ $.Values.storage.accessKey | quote }}
- name: {{ $keys }}_SECRET_ACCESS_KEY
  value: $(STORAGE_SECRET_KEY)
{{- end }}
{{- end -}}
