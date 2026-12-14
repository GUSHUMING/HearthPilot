# 狂野候选网络

## 弃牌术 E415

固定选择「弃牌术」后，在策略中选择「试用 warlock-discard-0.1.0+E420」。「自动匹配策略网络」在固定或随机选中弃牌术时继续核验并加载 E415。若核验失败，自动模式会记录原因并回退到语言模型。其他候选仍需指定。旧控制服务需要先更新，导入后请用实际套牌登记。替换卡牌会改变牌表，原绑定随之失效。

```text
### 弃牌术
AAEBAf0GBM4H1LMCj4ID9qEGDbW5A9XRA9DhA5iSBauSBZXKBteXB4SZB6StB8ayB9a+B9m+B8+/BwAA
```

[参考项目的弃牌术牌表](https://github.com/Lanternko/jev-hearthstone/blob/6c005c3cdfcd6656a2371bff5fe87abb21726285/decks/warlock-discard/list.json)、起手配置、攻略及两份 v5 模型均已按 Git 文件哈希核对。保留[原版 v5](https://github.com/Lanternko/jev-hearthstone/blob/6c005c3cdfcd6656a2371bff5fe87abb21726285/docs/selfplay-versions.md)作为对照。E415 从第 800 轮续训至 896 轮，完成 11,119 局、399,494 个学习方决策。30% 为镜像对战，其余以 4∶3∶3 分配给暗牧 E414、防战 E389 和海盗战 2 E406。海盗战 E404 和留出牌表仅用于此次评估。

两版使用同一模拟器 58edb5de5739 和同一批发牌，起始种子为 41510001、41520001。每组对每个对手先后手各 200 局，下表每格分母为 800 局，平局计入总数，无截断。

| 固定对手 | v5 胜场 | E415 胜场 | 胜场变化 |
|---|---:|---:|---:|
| 暗牧 E414 | 496 | 558 | +62 |
| 防战 E389 | 618 | 646 | +28 |
| 海盗战 E404 | 492 | 509 | +17 |
| 海盗战 2 E406 | 559 | 566 | +7 |
| 海盗战留出牌表 E380 | 532 | 559 | +27 |
| 弃牌术 v5 | 399 | 398 | −1 |
| 总胜场 | 3,096 | 3,236 | +140 |

两组分别多赢 59 和 81 局。按发牌种子合并同一组内的对手和先后手，用 400 组配对差值的标准误估计，平均提升 2.92 个百分点，近似 95% 区间为 +1.71 至 +4.12 个百分点。六个对手等权的模拟胜率为 64.50% 和 67.42%。此结果不能直接估计真实天梯胜率，镜像也未体现优势。

在项目目录复核时，输出文件名须未被占用。

```powershell
node scripts/eval-priest-shadow.mjs models/selfplay/warlock-discard-v5.json discard-baseline.json 200 41510001 warlock-discard
node scripts/eval-priest-shadow.mjs models/selfplay/warlock-discard-0.1.0+E415.json discard-E415.json 200 41510001 warlock-discard
```
