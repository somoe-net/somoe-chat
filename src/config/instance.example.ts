/**
 * instance.ts 的干净模板：新部署 / 开源使用时，把本文件内容复制到 instance.ts，
 * 再按自己的站点信息修改即可（本文件不参与构建，仅作参考模板）。
 */
import type { InstanceConfig } from './chat.config'

export const instanceConfig: InstanceConfig = {
  // 「互联联邦」站点列表：朋友博客各自部署的聊天室（同一联邦网络）。
  // 留空数组时，登录页服务器下拉与关于页会自动隐藏「互联联邦」区块。
  federatedHomeservers: [
    // {
    //   url: 'https://matrix.example.com',
    //   label: 'Example 聊天室',
    //   site: 'https://example.com/chat/',
    //   siteName: 'Example',
    //   description: '站点简介',
    //   icon: 'https://example.com/icon.png',
    //   color: '#8a8a8a',
    //   blog: 'https://example.com',
    // },
  ],

  // 关于页「链接」卡片（顺序即展示顺序；空数组则隐藏该卡片）
  aboutLinks: [
    {
      icon: 'code',
      title: 'GitHub 仓库',
      subtitle: 'somoe-net/somoe-chat',
      url: 'https://github.com/somoe-net/somoe-chat',
    },
    // {
    //   icon: 'globe',
    //   title: '线上使用',
    //   subtitle: 'https://chat.example.com',
    //   url: 'https://chat.example.com',
    // },
    // {
    //   icon: 'download',
    //   title: '客户端下载',
    //   note: 'Windows 桌面版',
    //   subtitle: 'somoe-chat-latest.exe',
    //   url: 'https://example.com/somoe-chat-latest.exe',
    // },
  ],

  // 关于页「主理人」卡片（null = 不展示）
  aboutOwner: null,

  // 注册页「申请邀请码」联系邮箱（空字符串则不显示该入口）
  registerContactEmail: '',

  // 登录成功后自动加入的房间（ID/别名均可；空数组 = 不自动加入）
  autoJoinRooms: [],
}
