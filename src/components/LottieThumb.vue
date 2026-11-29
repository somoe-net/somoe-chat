<script setup lang="ts">
import { ref } from 'vue'
import LottieFace from './LottieFace.vue'
import { lottiePosterUrl } from '../config/assetBase'

/**
 * 面板格子用的 Lottie 缩略图：
 * 默认显示预生成的首帧海报 webp（posters/，约 4KB/张），
 * 避免打开面板就并发拉取/解析几十个几百 KB 的动画 JSON；
 * 悬停时才挂载真正的 LottieFace 播放动画，移开即卸载回海报。
 * 海报缺失时回退为实时渲染。
 */
const props = withDefaults(
  defineProps<{
    /** 表情名（不含扩展名） */
    name: string
    /** 渲染尺寸（正方形，px） */
    size?: number
  }>(),
  { size: 44 },
)

const playing = ref(false)
/** 海报缺失（未生成/404）时回退实时渲染 */
const posterFailed = ref(false)
/** 动画已开始渲染：此时隐藏底下的首帧海报，避免透明帧透出海报形成重影 */
const animReady = ref(false)
</script>

<template>
  <span
    class="relative inline-block shrink-0"
    :style="{ width: `${props.size}px`, height: `${props.size}px` }"
    :aria-label="props.name"
    @mouseenter="playing = true"
    @mouseleave="playing = false; animReady = false"
  >
    <img
      v-if="!posterFailed"
      v-show="!animReady"
      :src="lottiePosterUrl(props.name)"
      alt=""
      class="size-full object-contain"
      loading="lazy"
      draggable="false"
      @error="posterFailed = true"
    />
    <LottieFace
      v-if="playing || posterFailed"
      :name="props.name"
      :size="props.size"
      class="absolute inset-0"
      @ready="animReady = true"
    />
  </span>
</template>
