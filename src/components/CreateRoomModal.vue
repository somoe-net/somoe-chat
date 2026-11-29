<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ArrowLeft,
  Boxes,
  DoorOpen,
  Eye,
  Globe,
  Hash,
  LoaderCircle,
  Lock,
  LogIn,
  MessageSquarePlus,
  Plus,
  Search,
  UserRound,
  Users,
  X,
} from '@lucide/vue'
import type {
  DirectoryUser,
  PublicRoom,
  RoomSummaryInfo,
  SpaceHierarchyRoom,
} from '../lib/matrix/types'
import { MatrixApiError } from '../lib/matrix/api'
import { matrix } from '../lib/matrix/client'
import UserAvatar from './UserAvatar.vue'

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'done', roomId: string): void
}>()

type Tab = 'dm' | 'group' | 'space' | 'join'

const tab = ref<Tab>('dm')
const busy = ref(false)
const error = ref('')

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') emit('close')
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})

// ---------- 发起私聊：全量用户列表 + 本地过滤 ----------

const dmTerm = ref('')
/** 全量用户（进入私聊页时一次性拉取，服务器上限 500） */
const allUsers = ref<DirectoryUser[]>([])
const usersLoading = ref(false)
let usersLoaded = false

async function loadAllUsers(): Promise<void> {
  if (usersLoaded || usersLoading.value) return
  usersLoading.value = true
  try {
    // 空关键词 = 返回全部可见用户（Tuwunel user_directory 空串恒匹配）
    allUsers.value = await matrix.searchUsers('', 500)
    usersLoaded = true
  } catch {
    allUsers.value = []
  } finally {
    usersLoading.value = false
  }
}

/** 本地过滤：按昵称或 userId，即时响应 */
const dmResults = computed(() => {
  const kw = dmTerm.value.trim().toLowerCase()
  if (!kw) return allUsers.value
  return allUsers.value.filter(
    (u) =>
      u.user_id.toLowerCase().includes(kw) ||
      (u.display_name ?? '').toLowerCase().includes(kw),
  )
})

watch(
  tab,
  (t) => {
    if (t === 'dm') void loadAllUsers()
  },
  { immediate: true },
)

async function startDm(userId: string): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const roomId = await matrix.createDirectChat(userId)
    emit('done', roomId)
  } catch {
    error.value = '私聊发起失败，请重试'
  } finally {
    busy.value = false
  }
}

// ---------- 新建群聊 / 新建空间（独立入口） ----------

const groupName = ref('')
const groupTopic = ref('')
const groupPublic = ref(false)

const spaceName = ref('')
const spaceTopic = ref('')
const spacePublic = ref(true)

/** 统一错误文案：透出服务器真实原因，别只说「请重试」 */
function errText(prefix: string, err: unknown, fallback: string): string {
  return err instanceof MatrixApiError ? `${prefix}：${err.message}` : fallback
}

async function createGroup(): Promise<void> {
  const name = groupName.value.trim()
  if (!name || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const roomId = await matrix.createRoom({
      name,
      topic: groupTopic.value.trim() || undefined,
      isPublic: groupPublic.value,
    })
    emit('done', roomId)
  } catch (err) {
    error.value = errText('群聊创建失败', err, '群聊创建失败，请重试')
  } finally {
    busy.value = false
  }
}

async function createSpaceAction(): Promise<void> {
  const name = spaceName.value.trim()
  if (!name || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const roomId = await matrix.createSpace({
      name,
      topic: spaceTopic.value.trim() || undefined,
      isPublic: spacePublic.value,
    })
    emit('done', roomId)
  } catch (err) {
    error.value = errText('空间创建失败', err, '空间创建失败，请重试')
  } finally {
    busy.value = false
  }
}

// ---------- 加入房间 ----------

const publicRooms = ref<PublicRoom[]>([])
const roomsLoading = ref(false)
/** 目录下一页游标（null = 已翻完） */
const roomsBatch = ref<string | null>(null)
const moreRoomsLoading = ref(false)
const joinTerm = ref('')
const manualInput = ref('')
const joiningId = ref<string | null>(null)

async function loadRooms(): Promise<void> {
  roomsLoading.value = true
  try {
    const { rooms, nextBatch } = await matrix.listPublicRooms()
    publicRooms.value = rooms
    roomsBatch.value = nextBatch
  } catch {
    publicRooms.value = []
    roomsBatch.value = null
  } finally {
    roomsLoading.value = false
  }
}

/** 目录翻下一页（按 room_id 去重后追加） */
async function loadMoreRooms(): Promise<void> {
  const batch = roomsBatch.value
  if (!batch || moreRoomsLoading.value) return
  moreRoomsLoading.value = true
  try {
    const { rooms, nextBatch } = await matrix.listPublicRooms(60, batch)
    const seen = new Set(publicRooms.value.map((r) => r.room_id))
    const fresh = rooms.filter((r) => !seen.has(r.room_id))
    publicRooms.value = [...publicRooms.value, ...fresh]
    roomsBatch.value = nextBatch
  } catch {
    /* ignore：保留现有列表，下次再试 */
  } finally {
    moreRoomsLoading.value = false
  }
}

const filteredRooms = ref<PublicRoom[]>([])

watch(
  [publicRooms, joinTerm],
  ([rooms, term]) => {
    const kw = term.trim().toLowerCase()
    filteredRooms.value = kw
      ? rooms.filter(
          (r) =>
            (r.name ?? '').toLowerCase().includes(kw) ||
            (r.canonical_alias ?? '').toLowerCase().includes(kw) ||
            r.room_id.toLowerCase().includes(kw),
        )
      : rooms
  },
  { immediate: true },
)

watch(
  tab,
  (t) => {
    if (t === 'join' && publicRooms.value.length === 0) void loadRooms()
  },
  { immediate: true },
)

async function joinRoom(roomIdOrAlias: string): Promise<void> {
  const target = roomIdOrAlias.trim()
  if (!target || busy.value) return
  busy.value = true
  joiningId.value = target
  error.value = ''
  knockHint.value = ''
  try {
    const roomId = await matrix.joinRoom(target)
    emit('done', roomId)
  } catch (err) {
    // M_FORBIDDEN：房间限制直接加入（invite/knock 规则）→ 提供敲门兜底
    if (err instanceof MatrixApiError && err.errcode === 'M_FORBIDDEN') {
      knockHint.value = target
      error.value = '直接加入被拒绝了，这个房间可能需要邀请或敲门'
    } else {
      error.value = '加入失败：房间不存在或无权加入'
    }
  } finally {
    busy.value = false
    joiningId.value = null
  }
}

/** 敲门兜底：M_FORBIDDEN 或目录 join_rule = knock 的房间 */
const knockHint = ref('')
const knockingId = ref<string | null>(null)

async function knockRoomAction(roomIdOrAlias: string): Promise<void> {
  const target = roomIdOrAlias.trim()
  if (!target || busy.value) return
  busy.value = true
  knockingId.value = target
  error.value = ''
  knockHint.value = ''
  try {
    await matrix.knockRoom(target)
    // 敲门成功：房间以「等待开门」状态出现在房间列表
    emit('close')
  } catch (err) {
    error.value =
      err instanceof MatrixApiError ? `敲门失败：${err.message}` : '敲门失败，请重试'
  } finally {
    busy.value = false
    knockingId.value = null
  }
}

// ---------- 房间预览卡（MSC3266 摘要，加入前先看看） ----------

const preview = ref<RoomSummaryInfo | null>(null)
/** 预览目标（房间 ID 或别名，加入/敲门时用它） */
const previewTarget = ref('')
const previewLoading = ref(false)
const previewError = ref('')

function clearPreview(): void {
  preview.value = null
  previewTarget.value = ''
  previewError.value = ''
}

async function previewRoom(roomIdOrAlias: string): Promise<void> {
  const target = roomIdOrAlias.trim()
  if (!target || busy.value) return
  previewTarget.value = target
  previewLoading.value = true
  previewError.value = ''
  preview.value = null
  error.value = ''
  knockHint.value = ''
  try {
    preview.value = await matrix.getRoomSummary(target)
  } catch (err) {
    previewError.value = err instanceof MatrixApiError ? err.message : '预览失败'
  } finally {
    previewLoading.value = false
  }
}

const JOIN_RULE_TEXT: Record<string, string> = {
  public: '公开可加入',
  knock: '需敲门',
  invite: '仅限邀请',
  restricted: '限指定房间成员',
  private: '私密',
}

const previewJoinRuleText = computed(
  () =>
    JOIN_RULE_TEXT[preview.value?.join_rule ?? ''] ??
    preview.value?.join_rule ??
    '加入规则未知',
)

/** 预览卡主按钮动作（open = 已在房间，直接跳转；waiting = 敲门等待中） */
function previewAction(): 'open' | 'join' | 'knock' | 'waiting' | 'invite' {
  const s = preview.value
  if (!s) return 'invite'
  if (s.membership === 'join') return 'open'
  if (s.membership === 'knock') return 'waiting'
  const jr = s.join_rule ?? 'public'
  if (jr === 'knock') return 'knock'
  if (jr === 'invite') return 'invite'
  return 'join'
}

// ---------- 空间层级浏览（MSC2946 /hierarchy） ----------

/** 当前浏览层级：空间房间 → 直接子房间列表 */
interface SpaceLevel {
  roomId: string
  name: string
  children: SpaceHierarchyRoom[]
}

const spaceBrowsing = ref(false)
const spaceLoading = ref(false)
const spaceError = ref('')
const spaceStack = ref<SpaceLevel[]>([])
/** /hierarchy 平铺结果，state_key → 房间摘要（子房间取名/徽标用） */
let spaceMap = new Map<string, SpaceHierarchyRoom>()

const spaceCurrent = computed(() => spaceStack.value[spaceStack.value.length - 1] ?? null)

/** 依据 children_state 展开某空间房间的直接子房间 */
function buildSpaceLevel(room: SpaceHierarchyRoom): SpaceLevel {
  const children = (room.children_state ?? [])
    .map((c) => spaceMap.get(c.state_key))
    .filter((r): r is SpaceHierarchyRoom => r !== undefined)
  return {
    roomId: room.room_id,
    name: room.name || room.canonical_alias || room.room_id,
    children,
  }
}

/** 进入空间浏览：拉全层级（根 + 深度优先平铺），从根开始展示 */
async function browseSpace(roomIdOrAlias: string): Promise<void> {
  const target = roomIdOrAlias.trim()
  if (!target || spaceLoading.value) return
  spaceLoading.value = true
  spaceError.value = ''
  error.value = ''
  try {
    const { root, rooms } = await matrix.getSpaceHierarchy(target)
    spaceMap = new Map(rooms.map((r) => [r.room_id, r]))
    spaceStack.value = [buildSpaceLevel(root)]
    spaceBrowsing.value = true
  } catch (err) {
    spaceError.value = err instanceof MatrixApiError ? err.message : '空间打不开'
  } finally {
    spaceLoading.value = false
  }
}

/** 进入子空间（下钻一层） */
function enterChildSpace(child: SpaceHierarchyRoom): void {
  const room = spaceMap.get(child.room_id)
  if (!room) return
  spaceStack.value = [...spaceStack.value, buildSpaceLevel(room)]
}

/** 返回上一层；退到根之上则退出空间浏览 */
function spaceLevelUp(): void {
  spaceStack.value = spaceStack.value.slice(0, -1)
  if (spaceStack.value.length === 0) exitSpaceBrowse()
}

function exitSpaceBrowse(): void {
  spaceBrowsing.value = false
  spaceStack.value = []
  spaceError.value = ''
  spaceMap = new Map()
}

/** 空间子房间条目「看看」目标（别名优先，和目录一致） */
function childTarget(child: SpaceHierarchyRoom): string {
  return child.canonical_alias || child.room_id
}
</script>

<template>
  <div
    class="fixed inset-0 z-40 grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]"
    role="dialog"
    aria-label="新建聊天"
    @click.self="emit('close')"
  >
    <div
      class="rise-in relative flex h-[560px] max-h-[86vh] w-full max-w-lg flex-col overflow-hidden rounded-[1.75rem] border border-line/70 bg-paper-card shadow-page"
  >
      <!-- 头部 -->
      <header class="flex items-center gap-2 px-5 pb-2 pt-5">
        <h2 class="font-hand text-lg text-ink">开始新聊天</h2>
        <button
          type="button"
          class="ml-auto grid size-9 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark"
          aria-label="关闭"
          @click="emit('close')"
        >
          <X class="size-5" />
        </button>
      </header>

      <!-- 标签栏 -->
      <nav class="flex flex-wrap gap-1 px-5 pb-3">
        <button
          v-for="t in (['dm', 'group', 'space', 'join'] as const)"
          :key="t"
          type="button"
          class="flex items-center gap-1.5 rounded-full px-3 py-1.5 font-hand text-xs transition-colors"
          :class="tab === t ? 'bg-accent/20 text-ink' : 'text-ink-soft hover:bg-paper-dark'"
          @click="tab = t"
        >
          <UserRound v-if="t === 'dm'" class="size-3.5" />
          <Users v-else-if="t === 'group'" class="size-3.5" />
          <Boxes v-else-if="t === 'space'" class="size-3.5" />
          <LogIn v-else class="size-3.5" />
          {{ t === 'dm' ? '发起私聊' : t === 'group' ? '新建群聊' : t === 'space' ? '新建空间' : '加入房间' }}
        </button>
      </nav>

      <div class="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
        <p v-if="error" class="mb-3 rounded-xl bg-red-400/10 px-3 py-2 text-xs text-red-400">
          {{ error }}
        </p>

        <!-- 发起私聊 -->
        <section v-if="tab === 'dm'" class="flex flex-col gap-2">
          <div
            class="sticky top-0 z-10 -mx-1 mb-1 flex items-center gap-2 rounded-full border border-line/60 bg-paper-card/95 px-3.5 py-2 backdrop-blur transition-colors focus-within:border-accent/60"
          >
            <Search class="size-4 shrink-0 text-ink-soft" />
            <input
              v-model="dmTerm"
              type="search"
              placeholder="搜索用户（昵称或 @id:server）…"
              class="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-soft/60"
            />
          </div>
          <div v-if="usersLoading" class="flex items-center justify-center gap-2 py-6 font-hand text-xs text-ink-soft">
            <LoaderCircle class="size-4 animate-spin" />
            正在翻开用户名单…
          </div>
          <template v-else>
            <p v-if="allUsers.length === 0" class="py-4 text-center font-hand text-xs text-ink-soft">
              服务器上暂时没有其他用户
            </p>
            <p v-else-if="dmResults.length === 0" class="py-4 text-center font-hand text-xs text-ink-soft">
              没有找到这样的用户
            </p>
            <button
              v-for="user in dmResults"
              :key="user.user_id"
              type="button"
              class="flex items-center gap-3 rounded-2xl px-2.5 py-2 text-left transition-colors hover:bg-paper-dark/70 disabled:cursor-wait disabled:opacity-60"
              :disabled="busy"
              @click="startDm(user.user_id)"
            >
              <UserAvatar
                :name="user.display_name || user.user_id"
                :seed="user.user_id"
                :mxc="user.avatar_url"
                :size="38"
              />
              <span class="min-w-0 flex-1">
                <span class="block truncate font-hand text-sm text-ink">
                  {{ user.display_name || user.user_id }}
                </span>
                <span class="block truncate text-[11px] text-ink-soft">{{ user.user_id }}</span>
              </span>
              <MessageSquarePlus class="size-4 shrink-0 text-accent" />
            </button>
          </template>
        </section>

        <!-- 新建群聊 -->
        <section v-else-if="tab === 'group'" class="flex flex-col gap-3.5">
          <label class="flex flex-col gap-1.5">
            <span class="font-hand text-xs text-ink-soft">群聊名称</span>
            <input
              v-model="groupName"
              type="text"
              class="rounded-2xl border border-line/70 bg-paper/60 px-3.5 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
              placeholder="给小群起个名字"
            />
          </label>
          <label class="flex flex-col gap-1.5">
            <span class="font-hand text-xs text-ink-soft">话题（可选）</span>
            <input
              v-model="groupTopic"
              type="text"
              class="rounded-2xl border border-line/70 bg-paper/60 px-3.5 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
              placeholder="这个群聊些什么呢"
            />
          </label>
          <label class="flex items-center gap-2.5">
            <input
              v-model="groupPublic"
              type="checkbox"
              class="size-4 accent-[var(--color-accent)]"
            />
            <span class="flex items-center gap-1 text-xs text-ink">
              <Globe class="size-3.5 text-ink-soft" />
              公开房间（出现在房间目录，任何人可加入）
            </span>
          </label>
          <button
            type="button"
            class="inline-flex w-fit items-center gap-1.5 rounded-full bg-accent px-4 py-2 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
            :disabled="!groupName.trim() || busy"
            @click="createGroup()"
          >
            <LoaderCircle v-if="busy" class="size-3.5 animate-spin" />
            <Plus v-else class="size-3.5" />
            创建群聊
          </button>
        </section>

        <!-- 新建空间 -->
        <section v-else-if="tab === 'space'" class="flex flex-col gap-3.5">
          <p class="font-hand text-[11px] leading-relaxed text-ink-soft">
            空间是房间的集合：把相关群聊组织成一棵树，放进目录供大家浏览、逐个加入
          </p>
          <label class="flex flex-col gap-1.5">
            <span class="font-hand text-xs text-ink-soft">空间名称</span>
            <input
              v-model="spaceName"
              type="text"
              class="rounded-2xl border border-line/70 bg-paper/60 px-3.5 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
              placeholder="给空间起个名字"
            />
          </label>
          <label class="flex flex-col gap-1.5">
            <span class="font-hand text-xs text-ink-soft">话题（可选）</span>
            <input
              v-model="spaceTopic"
              type="text"
              class="rounded-2xl border border-line/70 bg-paper/60 px-3.5 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
              placeholder="这个空间收集些什么呢"
            />
          </label>
          <label class="flex items-center gap-2.5">
            <input
              v-model="spacePublic"
              type="checkbox"
              class="size-4 accent-[var(--color-accent)]"
            />
            <span class="flex items-center gap-1 text-xs text-ink">
              <Globe class="size-3.5 text-ink-soft" />
              公开空间（出现在房间目录，任何人可浏览子房间）
            </span>
          </label>
          <button
            type="button"
            class="inline-flex w-fit items-center gap-1.5 rounded-full bg-accent px-4 py-2 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
            :disabled="!spaceName.trim() || busy"
            @click="createSpaceAction()"
          >
            <LoaderCircle v-if="busy" class="size-3.5 animate-spin" />
            <Plus v-else class="size-3.5" />
            创建空间
          </button>
        </section>

        <!-- 加入房间 -->
        <section v-else class="flex flex-col gap-3">
          <!-- 手动加入：先预览（MSC3266）再决定 -->
          <div class="flex items-center gap-2">
            <div
              class="flex flex-1 items-center gap-2 rounded-full border border-line/60 bg-paper/70 px-3.5 py-2 transition-colors focus-within:border-accent/60"
            >
              <Hash class="size-4 shrink-0 text-ink-soft" />
              <input
                v-model="manualInput"
                type="text"
                placeholder="房间 ID 或 #别名:server…"
                class="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-soft/60"
                @keydown.enter="previewRoom(manualInput)"
              />
            </div>
            <button
              type="button"
              class="shrink-0 rounded-full bg-accent px-4 py-2 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
              :disabled="!manualInput.trim() || busy"
              @click="previewRoom(manualInput)"
            >
              看看
            </button>
          </div>

          <!-- 预览加载中 -->
          <p
            v-if="previewLoading"
            class="flex items-center justify-center gap-2 rounded-2xl border border-line/60 bg-paper/50 py-5 font-hand text-xs text-ink-soft"
          >
            <LoaderCircle class="size-4 animate-spin" />
            正在翻看这个房间…
          </p>

          <!-- 预览失败：保留直接加入兜底 -->
          <div
            v-else-if="previewError"
            class="flex items-center gap-2 rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-2.5 text-xs text-ink"
          >
            <span class="min-w-0 flex-1">看不到房间详情：{{ previewError }}</span>
            <button
              type="button"
              class="shrink-0 rounded-full border border-accent/60 px-3 py-1 font-hand text-[11px] text-accent transition-colors hover:bg-accent hover:text-white disabled:cursor-wait disabled:opacity-60"
              :disabled="busy"
              @click="joinRoom(previewTarget)"
            >
              直接试试加入
            </button>
          </div>

          <!-- 房间预览卡 -->
          <article
            v-else-if="preview"
            class="relative rounded-2xl border border-line/70 bg-paper/60 p-4"
          >
            <button
              type="button"
              class="absolute right-2 top-2 grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark"
              aria-label="关闭预览"
              @click="clearPreview()"
            >
              <X class="size-4" />
            </button>
            <div class="flex items-center gap-3 pr-6">
              <UserAvatar
                :name="preview.name || preview.canonical_alias || preview.room_id"
                :seed="preview.room_id"
                :mxc="preview.avatar_url"
                :size="52"
              />
              <div class="min-w-0 flex-1">
                <p class="truncate font-hand text-sm text-ink">
                  {{ preview.name || preview.canonical_alias || preview.room_id }}
                </p>
                <p class="truncate text-[11px] text-ink-soft">
                  {{ preview.canonical_alias || preview.room_id }}
                </p>
              </div>
            </div>
            <p v-if="preview.topic" class="mt-2.5 line-clamp-3 text-xs leading-relaxed text-ink">
              {{ preview.topic }}
            </p>
            <div class="mt-3 flex flex-wrap items-center gap-1.5 text-[10px] text-ink-soft">
              <span v-if="preview.room_type === 'm.space'" class="flex items-center gap-0.5 rounded-full bg-washi-purple/30 px-2 py-0.5">
                <Boxes class="size-2.5" />空间
              </span>
              <span class="rounded-full bg-washi-blue/30 px-2 py-0.5">{{ preview.num_joined_members ?? 0 }} 位成员</span>
              <span class="rounded-full bg-washi-green/30 px-2 py-0.5">{{ previewJoinRuleText }}</span>
              <span v-if="preview.encryption" class="flex items-center gap-0.5 rounded-full bg-accent/20 px-2 py-0.5 text-accent">
                <Lock class="size-2.5" />已加密
              </span>
              <span v-if="preview.room_version" class="rounded-full bg-ink-soft/15 px-2 py-0.5">v{{ preview.room_version }}</span>
              <span v-if="preview.membership === 'invite'" class="rounded-full bg-washi-yellow/40 px-2 py-0.5">你被邀请了</span>
              <span v-if="preview.membership === 'knock'" class="rounded-full bg-washi-yellow/40 px-2 py-0.5">敲门等待中</span>
            </div>
            <button
              type="button"
              class="mt-3 inline-flex items-center gap-1.5 rounded-full px-4 py-2 font-hand text-xs shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100"
              :class="previewAction() === 'open' || previewAction() === 'join' || previewAction() === 'knock'
                ? 'bg-accent text-white'
                : 'border border-line/60 text-ink-soft'"
              :disabled="busy || previewAction() === 'waiting' || previewAction() === 'invite'"
              @click="previewAction() === 'open'
                ? emit('done', preview.room_id)
                : previewAction() === 'knock'
                  ? knockRoomAction(previewTarget)
                  : joinRoom(previewTarget)"
            >
              <LoaderCircle v-if="busy" class="size-3.5 animate-spin" />
              <DoorOpen v-else-if="previewAction() === 'knock'" class="size-3.5" />
              {{ previewAction() === 'open'
                ? '打开房间'
                : previewAction() === 'knock'
                  ? '敲门问问'
                  : previewAction() === 'join'
                    ? '加入房间'
                    : previewAction() === 'waiting'
                      ? '等待开门中…'
                      : '需要房间里的人邀请' }}
            </button>
            <button
              v-if="preview.room_type === 'm.space'"
              type="button"
              class="mt-2 inline-flex items-center gap-1.5 rounded-full border border-accent/50 px-4 py-1.5 font-hand text-xs text-accent transition-colors hover:bg-accent hover:text-white disabled:cursor-wait disabled:opacity-60"
              :disabled="spaceLoading || busy"
              @click="browseSpace(preview.room_id)"
            >
              <LoaderCircle v-if="spaceLoading" class="size-3.5 animate-spin" />
              <Boxes v-else class="size-3.5" />
              逛逛这个空间
            </button>
          </article>

          <!-- 直接加入被拒：敲门兜底 -->
          <p
            v-if="knockHint"
            class="flex items-center gap-2 rounded-2xl border border-accent/50 bg-washi-yellow/20 px-3.5 py-2.5 text-xs text-ink"
          >
            <DoorOpen class="size-4 shrink-0 text-accent" />
            <span class="min-w-0 flex-1">这个房间可能要先敲门，等里面的人开门～</span>
            <button
              type="button"
              class="shrink-0 rounded-full bg-accent px-3 py-1.5 font-hand text-[11px] text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
              :disabled="busy"
              @click="knockRoomAction(knockHint)"
            >
              <LoaderCircle v-if="knockingId === knockHint" class="inline size-3 animate-spin" />
              敲门问问
            </button>
          </p>

          <!-- 空间层级浏览（MSC2946） -->
          <div
            v-if="spaceBrowsing"
            class="flex flex-col gap-2 rounded-2xl border border-accent/40 bg-paper/50 p-3.5"
          >
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="grid size-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark"
                aria-label="返回上一层"
                @click="spaceLevelUp()"
              >
                <ArrowLeft class="size-4" />
              </button>
              <div class="min-w-0 flex-1">
                <p class="truncate font-hand text-sm text-ink">{{ spaceCurrent?.name }}</p>
                <p class="text-[11px] text-ink-soft">
                  {{ spaceCurrent?.children.length ?? 0 }} 个房间
                  <template v-if="spaceStack.length > 1"> · 第 {{ spaceStack.length }} 层</template>
                </p>
              </div>
              <button
                type="button"
                class="grid size-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark"
                aria-label="退出空间浏览"
                @click="exitSpaceBrowse()"
              >
                <X class="size-4" />
              </button>
            </div>
            <p
              v-if="spaceCurrent && spaceCurrent.children.length === 0"
              class="py-3 text-center font-hand text-xs text-ink-soft"
            >
              这个空间里还没有可见的房间
            </p>
            <div
              v-for="child in spaceCurrent?.children ?? []"
              :key="child.room_id"
              class="flex items-center gap-3 rounded-2xl px-2.5 py-2 transition-colors hover:bg-paper-dark/70"
            >
              <UserAvatar
                :name="child.name || child.canonical_alias || child.room_id"
                :seed="child.room_id"
                :mxc="child.avatar_url"
                :size="38"
              />
              <span class="min-w-0 flex-1">
                <span class="block truncate font-hand text-sm text-ink">
                  {{ child.name || child.canonical_alias || child.room_id }}
                </span>
                <span class="block truncate text-[11px] text-ink-soft">
                  {{ child.num_joined_members ?? 0 }} 人
                  <template v-if="child.join_rule === 'knock'"> · 需敲门进入</template>
                  <template v-else-if="child.join_rule === 'invite'"> · 仅限邀请</template>
                  <template v-if="child.topic"> · {{ child.topic }}</template>
                </span>
              </span>
              <button
                v-if="child.room_type === 'm.space'"
                type="button"
                class="shrink-0 rounded-full border border-accent/60 px-3 py-1 font-hand text-xs text-accent transition-colors hover:bg-accent hover:text-white disabled:cursor-wait disabled:opacity-60"
                :disabled="busy"
                @click="enterChildSpace(child)"
              >
                <Boxes class="inline size-3.5" />
                进入
              </button>
              <button
                v-else
                type="button"
                class="shrink-0 rounded-full border border-accent/60 px-3 py-1 font-hand text-xs text-accent transition-colors hover:bg-accent hover:text-white disabled:cursor-wait disabled:opacity-60"
                :disabled="busy"
                @click="previewRoom(childTarget(child))"
              >
                <Eye class="inline size-3.5" />
                看看
              </button>
            </div>
          </div>
          <p
            v-else-if="spaceError"
            class="flex items-center gap-2 rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-2.5 text-xs text-ink"
          >
            <span class="min-w-0 flex-1">空间打不开：{{ spaceError }}</span>
            <button
              type="button"
              class="shrink-0 rounded-full border border-accent/60 px-3 py-1 font-hand text-[11px] text-accent transition-colors hover:bg-accent hover:text-white"
              @click="exitSpaceBrowse()"
            >
              返回目录
            </button>
          </p>

          <!-- 目录搜索 -->
          <div
            v-if="!spaceBrowsing"
            class="flex items-center gap-2 rounded-full border border-line/60 bg-paper/70 px-3.5 py-2 transition-colors focus-within:border-accent/60"
          >
            <Search class="size-4 shrink-0 text-ink-soft" />
            <input
              v-model="joinTerm"
              type="search"
              placeholder="在公开房间目录里翻一翻…"
              class="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-soft/60"
            />
          </div>

          <div v-if="!spaceBrowsing && roomsLoading" class="flex items-center justify-center gap-2 py-6 font-hand text-xs text-ink-soft">
            <LoaderCircle class="size-4 animate-spin" />
            正在翻开房间目录…
          </div>
          <template v-else-if="!spaceBrowsing">
            <p v-if="filteredRooms.length === 0" class="py-4 text-center font-hand text-xs text-ink-soft">
              目录里暂时没有可加入的房间
            </p>
            <div
              v-for="room in filteredRooms"
              :key="room.room_id"
              class="flex items-center gap-3 rounded-2xl px-2.5 py-2 transition-colors hover:bg-paper-dark/70"
            >
              <UserAvatar
                :name="room.name || room.canonical_alias || room.room_id"
                :seed="room.room_id"
                :mxc="room.avatar_url"
                :size="38"
              />
              <span class="min-w-0 flex-1">
                <span class="block truncate font-hand text-sm text-ink">
                  {{ room.name || room.canonical_alias || room.room_id }}
                  <span
                    v-if="room.room_type === 'm.space'"
                    class="ml-1 inline-flex items-center gap-0.5 rounded-full bg-washi-purple/30 px-1.5 py-0.5 align-middle text-[10px] text-ink-soft"
                  >
                    <Boxes class="size-2.5" />空间
                  </span>
                </span>
                <span class="block truncate text-[11px] text-ink-soft">
                  {{ room.num_joined_members ?? 0 }} 人
                  <template v-if="room.join_rule === 'knock'"> · 需敲门进入</template>
                  <template v-else-if="room.join_rule === 'invite'"> · 仅限邀请</template>
                  <template v-if="room.topic"> · {{ room.topic }}</template>
                </span>
              </span>
              <button
                v-if="room.room_type === 'm.space'"
                type="button"
                class="shrink-0 rounded-full border border-accent/60 px-3 py-1 font-hand text-xs text-accent transition-colors hover:bg-accent hover:text-white disabled:cursor-wait disabled:opacity-60"
                :disabled="spaceLoading || busy"
                @click="browseSpace(room.canonical_alias || room.room_id)"
              >
                <LoaderCircle v-if="spaceLoading" class="inline size-3 animate-spin" />
                <Boxes v-else class="inline size-3.5" />
                逛逛
              </button>
              <button
                v-else
                type="button"
                class="shrink-0 rounded-full border border-accent/60 px-3 py-1 font-hand text-xs text-accent transition-colors hover:bg-accent hover:text-white disabled:cursor-wait disabled:opacity-60"
                :disabled="busy"
                @click="previewRoom(room.canonical_alias || room.room_id)"
              >
                <Eye class="inline size-3.5" />
                看看
              </button>
            </div>
            <!-- 目录分页：还有下一页时提供「加载更多」 -->
            <button
              v-if="roomsBatch"
              type="button"
              class="mx-auto flex items-center gap-1.5 rounded-full border border-line/60 px-4 py-1.5 font-hand text-xs text-ink-soft transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-60"
              :disabled="moreRoomsLoading"
              @click="loadMoreRooms()"
            >
              <LoaderCircle v-if="moreRoomsLoading" class="size-3.5 animate-spin" />
              加载更多房间
            </button>
          </template>
        </section>
      </div>
    </div>
  </div>
</template>
