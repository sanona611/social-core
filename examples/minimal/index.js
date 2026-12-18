import { SocialCore } from "@social-core/core-foundation";

const social = await SocialCore.create({
  app: { id: "demo-app" },
});

console.log({
  appId: social.appId,
  state: social.state,
  enabledModules: social.modules.initializedModules,
});

await social.close();
