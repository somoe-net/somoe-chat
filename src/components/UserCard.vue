<script setup lang="ts">
/**
 * 用户名片：点击消息头像 / 昵称弹出的轻量资料卡
 * （头像 + 昵称 + Matrix ID + 在线状态 + 私聊 / @ / 忽略快捷操作）
 * 与房间信息抽屉里的完整成员详情卡互补，看消息时不用打开抽屉。
 */
import { computed, onMounted, ref } from 'vue'
import { AtSign, Globe, LoaderCircle, MessageCircle, UserCheck, UserRoundX, X } from '@lucide/vue'
import { matrix } from '../lib/matrix/client'
import type { ChatRoom } from '../lib/matrix/types'
import UserAvatar from './UserAvatar.vue'

const props = defineProps<{
  userId: string
  /** 消息所在房间（取房内昵称 / 头像；话题串等无房间上下文时可空） */
  room?: ChatRoom | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'open-room', roomId: string): void
  (e: 'mention', userId: string): void
}>()

const isMe = computed(() => props.userId === matrix.me.value)

/** 服务器侧完整资料（displayname / avatar_url 等异步拉取） */
const profile = ref<Record<string, string>>({})
const profileLoading = ref(true)

onMounted(async () => {
  void matrix.fetchPresence(props.userId)
  try {
    profile.value = await matrix.getUserProfile(props.userId)
  } catch {
    /* 资料拉不到就用房内昵称兜底 */
  } finally {
    profileLoading.value = false
  }
})

const member = computed(() => props.room?.members.get(props.userId) ?? null)

/** 展示名：资料昵称 → 房内昵称 → userId */
const displayName = computed(
  () =>
    profile.value['displayname'] ||
    (props.room ? matrix.memberName(props.room, props.userId) : '') ||
    props.userId,
)

/** 头像 mxc：资料头像优先，回退房内头像 */
const avatarMxc = computed(() => profile.value['avatar_url'] || member.value?.avatarMxc)

/** 博客地址专用字段（blog.site.link）：名片上展示，点了新标签打开 */
const BLOG_FIELD = 'blog.site.link'

/** 博客地址：资料字段 blog.site.link */
const blogUrl = computed(() => (profile.value[BLOG_FIELD] ?? '').trim())

/** 博客链接 href：缺协议时补 https://，防止相对路径打开 */
const blogHref = computed(() =>
  blogUrl.value === '' ? '' : /^https?:\/\//i.test(blogUrl.value) ? blogUrl.value : `https://${blogUrl.value}`,
)

function openBlog(): void {
  const href = blogHref.value
  if (href) window.open(href, '_blank', 'noopener,noreferrer')
}

/** 内置资料键：不进名片自定义字段列表（博客地址走专用链接行） */
const CARD_RESERVED_KEYS = new Set([
  'displayname',
  'avatar_url',
  'blurhash',
  'tz',
  'us.cloke.msc4175.tz',
  BLOG_FIELD,
])

/** 自定义资料字段（MSC4133）：用户设置的全部展示，按字段名排序 */
const customFields = computed(() => {
  const fields: Array<{ key: string; value: string }> = []
  for (const [key, value] of Object.entries(profile.value)) {
    if (CARD_RESERVED_KEYS.has(key) || typeof value !== 'string' || value === '') continue
    fields.push({ key, value })
  }
  fields.sort((a, b) => a.key.localeCompare(b.key))
  return fields
})

/** 在线状态文案（状态未知不误报离线） */
const presenceText = computed(() => {
  const info = matrix.presences.get(props.userId)
  if (info?.statusMsg) return info.statusMsg
  const presence = info?.presence ?? 'unknown'
  if (presence === 'online') return '在线'
  if (presence === 'unavailable') return '离开'
  if (presence === 'unknown') return '状态未知'
  return '离线'
})

const dmBusy = ref(false)

async function startDm(): Promise<void> {
  if (dmBusy.value || isMe.value) return
  dmBusy.value = true
  try {
    const roomId = await matrix.createDirectChat(props.userId)
    emit('open-room', roomId)
  } catch {
    /* 失败静默：按钮恢复可重试 */
  } finally {
    dmBusy.value = false
  }
}

const ignoring = ref(false)

async function toggleIgnore(): Promise<void> {
  if (ignoring.value || isMe.value) return
  ignoring.value = true
  try {
    await matrix.toggleIgnoreUser(props.userId, !matrix.ignoredUsers.has(props.userId))
  } catch {
    /* ignore */
  } finally {
    ignoring.value = false
  }
}
</script>

<template>
  <div
    class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]"
    role="dialog"
    aria-label="用户名片"
    @click.self="emit('close')"
    @keydown.esc="emit('close')"
  >
    <div
      class="rise-in w-full max-w-xs rounded-[1.5rem] border border-line/70 bg-paper-card p-4 shadow-page"
    >
      <div class="flex items-start justify-between">
        <p class="font-hand text-xs text-ink-soft">用户名片</p>
        <button
          type="button"
          class="grid size-6 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
          aria-label="关闭名片"
          @click="emit('close')"
        >
          <X class="size-4" />
        </button>
      </div>

      <div class="mt-2 flex flex-col items-center">
        <UserAvatar
          :name="displayName"
          :seed="userId"
          :mxc="avatarMxc"
          :size="64"
          show-presence
        />
        <p class="mt-2 max-w-full truncate font-hand text-sm text-ink">
          {{ displayName }}
          <LoaderCircle v-if="profileLoading" class="inline size-3 animate-spin text-ink-soft" />
        </p>
        <p class="max-w-full truncate text-[11px] text-ink-soft">{{ userId }}</p>
        <button
          v-if="blogUrl"
          type="button"
          class="mt-1.5 flex max-w-full items-center gap-1 rounded-full bg-paper-dark/70 px-2.5 py-0.5 text-[11px] text-accent transition-colors hover:bg-accent/10"
          :aria-label="`访问 ${displayName} 的博客`"
          :title="blogUrl"
          @click="openBlog()"
        >
          <Globe class="size-3 shrink-0" />
          <span class="truncate">{{ blogUrl }}</span>
        </button>
        <p class="mt-1 rounded-full bg-paper-dark/70 px-2 py-0.5 text-[11px] text-ink-soft">
          {{ presenceText }}
        </p>
        <!-- 自定义资料字段（MSC4133）：全部展示（博客地址走上方专用链接） -->
        <div
          v-if="customFields.length > 0"
          class="mt-3 flex max-h-40 w-full flex-col gap-1 overflow-y-auto rounded-2xl border border-line/60 bg-paper/50 p-2"
        >
          <p
            v-for="f in customFields"
            :key="f.key"
            class="flex items-baseline justify-between gap-2 px-1 text-[11px] text-ink"
          >
            <span class="max-w-[40%] shrink-0 truncate font-medium text-ink-soft" :title="f.key">{{ f.key }}</span>
            <span class="min-w-0 flex-1 break-all text-right" :title="f.value">{{ f.value }}</span>
          </p>
        </div>
      </div>

      <div v-if="!isMe" class="mt-4 grid grid-cols-3 gap-1.5">
        <button
          type="button"
          class="flex flex-col items-center gap-1 rounded-2xl border border-line/60 py-2 text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="dmBusy"
          @click="startDm()"
        >
          <LoaderCircle v-if="dmBusy" class="size-4 animate-spin" />
          <MessageCircle v-else class="size-4" />
          私聊
        </button>
        <button
          type="button"
          class="flex flex-col items-center gap-1 rounded-2xl border border-line/60 py-2 text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
          @click="emit('mention', userId); emit('close')"
        >
          <AtSign class="size-4" />
          提及
        </button>
        <button
          type="button"
          class="flex flex-col items-center gap-1 rounded-2xl border border-line/60 py-2 text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="ignoring"
          @click="toggleIgnore()"
        >
          <LoaderCircle v-if="ignoring" class="size-4 animate-spin" />
          <UserCheck v-else-if="matrix.ignoredUsers.has(userId)" class="size-4" />
          <UserRoundX v-else class="size-4" />
          {{ matrix.ignoredUsers.has(userId) ? '已忽略' : '忽略' }}
        </button>
      </div>
      <p v-else class="mt-4 text-center font-hand text-xs text-ink-soft">这是你自己的名片</p>
    </div>
  </div>
</template>
