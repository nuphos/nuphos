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
{{- /* The backend reaches RustFS inside the cluster; clients get URLs signed for storage.url. */}}
{{- $storageEndpoint := printf "http://%s-rustfs:9000" (include "nuphos.fullname" .) -}}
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
- name: MONGO_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: MONGO_PASSWORD
- name: MONGODB_URI
  value: mongodb://nuphos:$(MONGO_PASSWORD)@{{ include "nuphos.mongoHost" . }}:27017/nuphos?authSource=admin&replicaSet=rs0&directConnection=true
- name: MONGODB_DB
  value: nuphos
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
# Cron triggers, background thread queues, journal sealing and more than one
# replica need Redis; without it they are off.
- name: ATLAS_REDIS_ENABLED
  value: {{ ternary "true" "false" (ne $redis "") | quote }}
{{- if $redis }}
- name: REDIS_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: REDIS_PASSWORD
      # Your own Redis may run without a password, or carry it in its URL.
      optional: {{ ne $redis "valkey" }}
{{- end }}
{{- if eq $redis "valkey" }}
- name: ATLAS_REDIS_URL
  value: {{ printf "redis://%s-valkey:6379/0" (include "nuphos.fullname" .) }}
{{- else if has $redis (list "url" "urlSecret") }}
- name: ATLAS_REDIS_URL
  valueFrom:
    secretKeyRef:
      {{- if eq $redis "url" }}
      name: {{ $secret }}
      key: ATLAS_REDIS_URL
      {{- else }}
      name: {{ .Values.redis.urlSecret.name }}
      key: {{ .Values.redis.urlSecret.key }}
      {{- end }}
{{- end }}
- name: STORAGE_SECRET_KEY
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: STORAGE_SECRET_KEY
- name: NUPHOS_FILE_TRANSFER_S3_BUCKET
  value: nuphos-file-transfers
- name: NUPHOS_FILE_TRANSFER_S3_REGION
  value: us-east-1
- name: NUPHOS_FILE_TRANSFER_S3_ENDPOINT
  value: {{ $storageEndpoint }}
- name: NUPHOS_FILE_TRANSFER_S3_PUBLIC_ENDPOINT
  value: {{ $storageUrl }}
- name: NUPHOS_FILE_TRANSFER_S3_ACCESS_KEY_ID
  value: {{ .Values.storage.accessKey | quote }}
- name: NUPHOS_FILE_TRANSFER_S3_SECRET_ACCESS_KEY
  value: $(STORAGE_SECRET_KEY)
- name: ATLAS_SKILLS_BUCKET
  value: nuphos-skills
- name: ATLAS_SKILLS_S3_REGION
  value: us-east-1
- name: ATLAS_SKILLS_S3_ENDPOINT
  value: {{ $storageEndpoint }}
- name: ATLAS_SKILLS_S3_ACCESS_KEY_ID
  value: {{ .Values.storage.accessKey | quote }}
- name: ATLAS_SKILLS_S3_SECRET_ACCESS_KEY
  value: $(STORAGE_SECRET_KEY)
# Sealed audit journal segments; sealing runs on the Redis scheduler.
- name: JOURNAL_S3_BUCKET
  value: nuphos-journal
- name: JOURNAL_S3_REGION
  value: us-east-1
- name: JOURNAL_S3_ENDPOINT
  value: {{ $storageEndpoint }}
- name: JOURNAL_AWS_ACCESS_KEY_ID
  value: {{ .Values.storage.accessKey | quote }}
- name: JOURNAL_AWS_SECRET_ACCESS_KEY
  value: $(STORAGE_SECRET_KEY)
{{- end -}}
