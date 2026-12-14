{{- define "nuphos.fullname" -}}
{{- if contains .Chart.Name .Release.Name -}}
{{- .Release.Name | trunc 50 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name .Chart.Name | trunc 50 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "nuphos.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end -}}

{{/* Usage: include "nuphos.selectorLabels" (list $ "backend") */}}
{{- define "nuphos.selectorLabels" -}}
{{- $ := index . 0 -}}
app.kubernetes.io/name: {{ $.Chart.Name }}
app.kubernetes.io/instance: {{ $.Release.Name }}
app.kubernetes.io/component: {{ index . 1 }}
{{- end -}}

{{- define "nuphos.secretName" -}}
{{- .Values.secrets.existingSecret | default (printf "%s-secrets" (include "nuphos.fullname" .)) -}}
{{- end -}}

{{/* Stable pod DNS name; the replica set member and backend URI both use it. */}}
{{- define "nuphos.mongoHost" -}}
{{- $name := printf "%s-mongo" (include "nuphos.fullname" .) -}}
{{- printf "%s-0.%s.%s.svc" $name $name .Release.Namespace -}}
{{- end -}}

{{/*
Where the backend's Redis comes from: valkey, url, urlSecret, sentinels, or empty
for none. Fails when more than one is set.
*/}}
{{- define "nuphos.redisSource" -}}
{{- $r := .Values.redis -}}
{{- $set := list -}}
{{- if .Values.valkey.enabled }}{{ $set = append $set "valkey" }}{{ end -}}
{{- if $r.url }}{{ $set = append $set "url" }}{{ end -}}
{{- if $r.urlSecret.name }}{{ $set = append $set "urlSecret" }}{{ end -}}
{{- if $r.sentinels }}{{ $set = append $set "sentinels" }}{{ end -}}
{{- if gt (len $set) 1 -}}
{{- fail (printf "Redis is set more than once (%s): with your own Redis, set valkey.enabled=false and only one of redis.url, redis.urlSecret.name or redis.sentinels" (join ", " $set)) -}}
{{- end -}}
{{- if and $r.url .Values.secrets.existingSecret -}}
{{- fail "redis.url is kept in the chart's Secret, which secrets.existingSecret replaces: put ATLAS_REDIS_URL in that Secret and set redis.urlSecret.name instead" -}}
{{- end -}}
{{- first $set | default "" -}}
{{- end -}}

{{- define "nuphos.backendUrl" -}}
{{- required "backend.url is required" .Values.backend.url | trimSuffix "/" -}}
{{- end -}}

{{- define "nuphos.storageUrl" -}}
{{- required "storage.url is required" .Values.storage.url | trimSuffix "/" -}}
{{- end -}}

{{/* The backend's service account name, empty for the namespace default. */}}
{{- define "nuphos.backendServiceAccount" -}}
{{- $sa := .Values.backend.serviceAccount -}}
{{- if $sa.create -}}
{{- $sa.name | default (printf "%s-backend" (include "nuphos.fullname" .)) -}}
{{- else -}}
{{- $sa.name -}}
{{- end -}}
{{- end -}}
