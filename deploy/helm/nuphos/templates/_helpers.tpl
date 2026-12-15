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
Where the backend's Redis comes from: valkey, urlSecret, or empty for none.
*/}}
{{- define "nuphos.redisSource" -}}
{{- if and .Values.valkey.enabled .Values.redis.urlSecret.name -}}
{{- fail "Redis is set twice: to use your own Redis through redis.urlSecret.name, set valkey.enabled=false" -}}
{{- end -}}
{{- if .Values.valkey.enabled }}valkey{{ else if .Values.redis.urlSecret.name }}urlSecret{{ end -}}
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
