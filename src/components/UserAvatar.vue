<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { matrix } from '../lib/matrix/client'
import { avatarColor, initialOf } from '../utils/format'

const props = defineProps<{
  name: string
  /** 头像底色/占位字 seed（一般传 userId） */
  seed: string
  /** mxc:// 头像，无则显示占位字 */
  mxc?: string
  /** http(s) 直链头像（中继转发者等），优先于 mxc；加载失败回退占位字 */
  url?: string
  size?: number
  /** 在线状态圆点（online 显示绿点） */
  showPresence?: boolean
}>()

const size = props.size ?? 40
const mxcUrl = ref<string | null>(null)
const imgFailed = ref(false)
const presence = computed(() => (props.showPresence ? matrix.presenceOf(props.seed) : 'offline'))

// 无状态记录（常见于联邦用户）→ 按需向服务器查询，60s 冷却在 client 侧去重
watch(
  () => [props.showPresence, props.seed, presence.value] as const,
  ([show, seed, state]) => {
    if (show && state === 'unknown') void matrix.fetchPresence(seed)
  },
  { immediate: true },
)

watch(
  () => [props.url, props.mxc],
  () => {
    imgFailed.value = false
  },
)

watch(
  () => props.mxc,
  async (mxc) => {
    mxcUrl.value = null
    if (!mxc) return
    try {
      mxcUrl.value = await matrix.resolveMedia(mxc, 128, 128)
    } catch {
      mxcUrl.value = null
    }
  },
  { immediate: true },
)

const imgSrc = computed(() => {
  if (imgFailed.value) return null
  if (props.url) return props.url
  return mxcUrl.value
})
</script>

<template>
  <span class="relative inline-block shrink-0">
    <span
      class="grid select-none place-items-center overflow-hidden rounded-2xl font-hand text-white shadow-sticker"
      :style="{
        width: `${size}px`,
        height: `${size}px`,
        backgroundColor: avatarColor(seed),
        fontSize: `${Math.round(size * 0.42)}px`,
      }"
      :aria-label="name"
    >
      <img
        v-if="imgSrc"
        :src="imgSrc"
        :alt="name"
        class="size-full object-cover"
        loading="lazy"
        referrerpolicy="no-referrer"
        @error="imgFailed = true"
      />
      <template v-else>{{ initialOf(name) }}</template>
    </span>
    <span
      v-if="showPresence && (presence === 'online' || presence === 'unavailable')"
      class="absolute bottom-0 right-0 size-3 rounded-full border-2 border-paper-card"
      :class="presence === 'online' ? 'bg-emerald-500' : 'bg-amber-500'"
      :aria-label="presence === 'online' ? '在线' : '离开'"
    ></span>
  </span>
</template>
