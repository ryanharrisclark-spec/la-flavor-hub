import type { ChannelState } from '../types/channel';

export const DEFAULT_AVATAR_URL = '/src/assets/images/la_flavor_avatar_1798452159179.jpg';
export const SAMPLE_SIGNATURE_DISH = '/src/assets/images/flavor_signature_dish_1798452159849.jpg';
export const SAMPLE_STREET_TACOS = '/src/assets/images/flavor_street_tacos_1798452159851.jpg';
export const SAMPLE_ICED_DRINK = '/src/assets/images/flavor_iced_drink_1798452159815.jpg';
export const SAMPLE_SPICE_SPREAD = '/src/assets/images/flavor_spice_spread_1798452160388.jpg';

export function createSeedState(): ChannelState {
  return {
    channel: {
      name: 'La Flavor Hub',
      avatarSrc: DEFAULT_AVATAR_URL,
      description:
        'Bold small-batch plates, house chili oils, street flatbreads, and weekly tasting drops. Tap Join Channel to catch every fresh menu release first.',
      subscribers: 90,
      telegramUrl: 'https://t.me/laflavorhub',
      verified: true,
    },
    settings: {
      reactionsEnabled: true,
    },
    posts: [
      {
        id: 'post_welcome_pinned',
        text:
          'Welcome to La Flavor Hub\n\nThis is our official channel feed for fresh kitchen drops, weekend tasting menus, behind-the-pass snapshots, and seasonal drink pairings.\n\nTurn on notifications on Telegram so you never miss limited plates when they go live each week.',
        media: [
          {
            id: 'media_welcome_1',
            type: 'image',
            src: SAMPLE_SPICE_SPREAD,
            mimeType: 'image/jpeg',
            name: 'tasting-spread.jpg',
          },
        ],
        timestamp: '2026-12-20T10:15:00.000Z',
        views: 184,
        reactions: {
          '🔥': 14,
          '❤️': 19,
          '🎉': 7,
        },
        pinned: true,
      },
      {
        id: 'post_announcement',
        text:
          'This week on the board:\n\n• Crispy herb-glazed chicken platter with roasted garlic & cilantro-lime crema\n• Charred flatbread tacos with smoky marinated steak and pickled red onions\n• Spiced mango passionfruit spritz poured over crushed ice\n\nDrop a reaction below if you want the house chili crisp oil recipe posted next.',
        media: [],
        timestamp: '2026-12-23T15:40:00.000Z',
        views: 142,
        reactions: {
          '👍': 12,
          '🤩': 8,
          '💯': 6,
        },
        pinned: false,
      },
      {
        id: 'post_gallery_weekend',
        text:
          'Weekend tasting gallery from the kitchen table. Tap any photo to inspect full screen and swipe through the full lineup.',
        media: [
          {
            id: 'media_gallery_1',
            type: 'image',
            src: SAMPLE_SIGNATURE_DISH,
            mimeType: 'image/jpeg',
            name: 'herb-glazed-chicken.jpg',
          },
          {
            id: 'media_gallery_2',
            type: 'image',
            src: SAMPLE_STREET_TACOS,
            mimeType: 'image/jpeg',
            name: 'grilled-flatbread-tacos.jpg',
          },
          {
            id: 'media_gallery_3',
            type: 'image',
            src: SAMPLE_ICED_DRINK,
            mimeType: 'image/jpeg',
            name: 'mango-passion-spritz.jpg',
          },
          {
            id: 'media_gallery_4',
            type: 'image',
            src: SAMPLE_SPICE_SPREAD,
            mimeType: 'image/jpeg',
            name: 'mezze-and-chili-oil.jpg',
          },
        ],
        timestamp: '2026-12-25T18:22:00.000Z',
        views: 215,
        reactions: {
          '🔥': 21,
          '🥰': 11,
          '👏': 9,
          '❤️': 16,
        },
        pinned: false,
      },
      {
        id: 'post_drink_pairing',
        text:
          'Afternoon pour: Spiced Mango & Blood Orange Spritz.\n\nCold-pressed mango base layered with tart passionfruit, cracked pink peppercorn syrup, sparkling soda, and fresh garden mint.',
        media: [
          {
            id: 'media_drink_1',
            type: 'image',
            src: SAMPLE_ICED_DRINK,
            mimeType: 'image/jpeg',
            name: 'afternoon-spritz.jpg',
          },
        ],
        timestamp: '2026-12-27T14:05:00.000Z',
        views: 118,
        reactions: {
          '🤩': 9,
          '😮': 4,
          '😁': 5,
        },
        pinned: false,
      },
      {
        id: 'post_latest_drop',
        text:
          'Fresh off the griddle tonight: blistered flatbread tacos alongside the herb-crusted chicken plate. Pairs straight up with extra lime and the green salsa.\n\nJoin the Telegram channel for early pickup slots and secret tasting drops.',
        media: [
          {
            id: 'media_latest_1',
            type: 'image',
            src: SAMPLE_STREET_TACOS,
            mimeType: 'image/jpeg',
            name: 'flatbread-tacos-drop.jpg',
          },
          {
            id: 'media_latest_2',
            type: 'image',
            src: SAMPLE_SIGNATURE_DISH,
            mimeType: 'image/jpeg',
            name: 'herb-chicken-drop.jpg',
          },
        ],
        timestamp: '2026-12-28T09:30:00.000Z',
        views: 94,
        reactions: {
          '🔥': 13,
          '💯': 10,
          '🙏': 4,
        },
        pinned: false,
      },
    ],
  };
}
