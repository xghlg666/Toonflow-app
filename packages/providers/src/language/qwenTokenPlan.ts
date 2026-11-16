const rules = [
  {
    type: "input",
    field: "apiKey" as const,
    title: "API Key",
    value: "",
    props: { type: "password", showPassword: true, autocomplete: "off", placeholder: "sk-sp-..." },
  },
];

export default {
  id: "qwenTokenPlan" as const,
  label: "阿里 Token Plan",
  icon: "data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkJhaUxpYW48L3RpdGxlPjxwYXRoIGQ9Ik02LjMzNiA4LjkxOXY2LjE2Mmw1LjMzNS0zLjA4M0w2LjMzNyA4LjkyeiIgZmlsbD0iIzFDNTRFMyI+PC9wYXRoPjxwYXRoIGQ9Ik0yMS4zOTQgNS4yODhzLS4wMDYtLjAwNi0uMDEtLjAwNkwxNy4wMSAyLjc1NCA2LjMzNiA4LjkybDUuMzM1IDMuMDgyIDkuNzAxLTUuNi4wMTYtLjAxYS42MzUuNjM1IDAgMDAuMDA2LTEuMXYtLjAwM3oiIGZpbGw9IiNBQTlBRkYiPjwvcGF0aD48cGF0aCBkPSJNMjEuNzEgMTIuNDY1YS42Mi42MiAwIDAwLS4zMTYuMDg1cy0uMDA2IDAtLjAwOS4wMDNsLTQuMzc1IDIuNTI4IDUuMDUgMi45MTVoLjAwNmEyLjA2IDIuMDYgMCAwMC4yOC0xLjA0di0zLjg1NWEuNjM3LjYzNyAwIDAwLS42MzYtLjYzNnoiIGZpbGw9IiMwMEVBRDEiPjwvcGF0aD48cGF0aCBkPSJNMjIuMDYgMTcuOTk2bC01LjA1LTIuOTE1TDYuMzQgMjEuMjQybDQuMjcgMi40NjVzLjAxNi4wMDYuMDIyLjAxMmEyLjEwMiAyLjEwMiAwIDAwMi4wOTMgMGMuMDA2LS4wMDMuMDE2LS4wMDYuMDIyLS4wMTJsOC41MzgtNC45M2MuMDAzIDAgLjAwNi0uMDAzLjAxLS4wMDYuMzIxLS4xODMuNTg5LS40NS43NzUtLjc3MmgtLjAwNmwtLjAwNC0uMDAzeiIgZmlsbD0iIzAwQ0VDOSI+PC9wYXRoPjxwYXRoIGQ9Ik0xMS42NzIgMTEuOTk4bC01LjMzNiAzLjA4My0xLjQ0NC44MzItMy42MDUgMi4wODNIMS4yOGMuMTczLjMwMy40MTYuNTU1LjcwOS43MzhsLjA3OC4wNDQuMDE2LjAxLjAyLjAxMiA0LjIzMiAyLjQ0MiAxMC42NzEtNi4xNjEtNS4zMzUtMy4wODJ6IiBmaWxsPSIjMDBFQUQxIj48L3BhdGg+PHBhdGggZD0iTTEyLjc0LjI5Yy0uMS0uMDYtLjIwOC0uMTA3LS4zMTUtLjE0OC0uMDItLjAwNi0uMDM4LS4wMTYtLjA1Ny0uMDIyYTIuMTIxIDIuMTIxIDAgMDAtLjctLjEyYy0uMjMzIDAtLjQ1Ny4wMzgtLjY2OC4xMWwtLjAzMS4wMWEyLjE5NiAyLjE5NiAwIDAwLS4zNzIuMTdMMi4wNjggNS4yMjJzLS4wMDMgMC0uMDA2LjAwM2MtLjMyNC4xODMtLjU5Mi40NTEtLjc4MS43NzNoLjAwNmw1LjA0OSAyLjkxOEwxNy4wMSAyLjc1OCAxMi43NC4yOXoiIGZpbGw9IiM3MzQ3RkYiPjwvcGF0aD48cGF0aCBkPSJNMS4yODcgNi4wMDFIMS4yOEEyLjA2IDIuMDYgMCAwMDEgNy4wNDF2OS45MTVjMCAuMzc4LjEuNzM1LjI4IDEuMDQzaC4wMDdsNS4wNDktMi45MThWOC45MTlsLTUuMDUtMi45MTh6IiBmaWxsPSIjMDQyM0RBIj48L3BhdGg+PC9zdmc+",
  version: "1.0.0",
  apiUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
  protocol: "openai-completions",
  readme: `阿里云百炼 Token Plan 套餐内的文本模型，使用套餐专属 API Key（sk-sp- 开头）。

- 模型清单依据 [Token Plan 个人版支持的模型](https://platform.qianwenai.com/docs/token-plan/personal/token-plan-personal-overview)，套餐调整后请以该页为准。
- \`auto\` 由平台自动路由，不支持 tool_choice 与思考预算，Agent 场景建议改用具体模型。
- 官方条款限定 Token Plan 仅供订阅者本人在交互式工具中使用，请自行评估使用范围。`,
  rules,
  models: [
    { id: "qwen4-max", label: "Qwen4 Max", type: "text" },
    { id: "qwen3.8-max", label: "Qwen3.8 Max", type: "text" },
    { id: "qwen3.8-flash", label: "Qwen3.8 Flash", type: "text" },
    { id: "qwen3.7-max", label: "Qwen3.7 Max", type: "text" },
    { id: "qwen3.7-plus", label: "Qwen3.7 Plus", type: "text" },
    { id: "qwen3.6-flash", label: "Qwen3.6 Flash", type: "text" },
    { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro", type: "text" },
    { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", type: "text" },
    { id: "deepseek-v4-flash-0731", label: "DeepSeek V4 Flash 0731", type: "text" },
    { id: "glm-5.3", label: "GLM-5.3", type: "text" },
    { id: "glm-5.2", label: "GLM-5.2", type: "text" },
    { id: "auto", label: "Auto（平台自动路由）", type: "text" },
    { id: "decision-model-preview", label: "Decision Model Preview", type: "text" },
  ],
} satisfies ProviderDefinition<typeof rules>;
