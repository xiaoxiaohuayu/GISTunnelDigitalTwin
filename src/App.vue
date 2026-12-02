<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import ViewportLoading from './components/ViewportLoading.vue'
import ViewportError from './components/ViewportError.vue'
import { useAppRouter } from './router'

const { isStudioRoute, isStudioControlRoute } = useAppRouter()

const TunnelStudioView = defineAsyncComponent({
  loader: () => import('./studio/views/TunnelStudioView.vue'),
  loadingComponent: ViewportLoading,
  errorComponent: ViewportError,
  delay: 200,
  timeout: 30000,
})

const TunnelStudioPreviewView = defineAsyncComponent({
  loader: () => import('./studio/views/TunnelStudioPreviewView.vue'),
  loadingComponent: ViewportLoading,
  errorComponent: ViewportError,
  delay: 200,
  timeout: 30000,
})

const TunnelStudioControlView = defineAsyncComponent({
  loader: () => import('./studio/views/TunnelStudioControlView.vue'),
  loadingComponent: ViewportLoading,
  errorComponent: ViewportError,
  delay: 200,
  timeout: 30000,
})
</script>

<template>
  <el-config-provider :locale="zhCn">
    <TunnelStudioControlView v-if="isStudioControlRoute" />
    <TunnelStudioView v-else-if="isStudioRoute" />
    <TunnelStudioPreviewView v-else />
  </el-config-provider>
</template>
