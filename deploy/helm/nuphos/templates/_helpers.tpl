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

{{/* Stable pod DNS name of the bundled Redis; Sentinel reports it as the master. */}}
{{- define "nuphos.redisHost" -}}
{{- $name := printf "%s-redis" (include "nuphos.fullname" .) -}}
{{- printf "%s-0.%s.%s.svc" $name $name .Release.Namespace -}}
{{- end -}}

{{/* Comma-separated Sentinel addresses, empty when the backend runs without Redis. */}}
{{- define "nuphos.redisSentinels" -}}
{{- if .Values.redis.enabled -}}
{{- printf "%s:26379" (include "nuphos.redisHost" .) -}}
{{- else -}}
{{- join "," .Values.redis.external.sentinels -}}
{{- end -}}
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
