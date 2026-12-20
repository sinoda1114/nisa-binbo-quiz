/** 回答後のみ渡す図解データ。例や条件は問題の解説に対応する。 */
export type VisualExplanation = { style: "add" | "flow" | "ratio" | "compare"; items: { label: string; value: string }[]; note: string; ratioPct?: number };
export const VISUAL_EXPLANATIONS: Record<string, VisualExplanation> = {
  practice1: { style: "add", items: [{label:"つみたて投資枠",value:"年120万円"},{label:"成長投資枠",value:"年240万円"},{label:"年間合計",value:"360万円"}], note:"1,800万円は年間ではなく、非課税保有限度額です。" },
  q1: { style: "flow", items: [{label:"コーヒー",value:"小さな出費"},{label:"コンビニ",value:"何気ない買い物"},{label:"積み重ね",value:"大きな金額に"}], note:"金額だけでなく、自分にとって大切な支出か考えるきっかけになります。" },
  q2: { style: "compare", items: [{label:"住んでいる自治体",value:"返礼品は原則なし"},{label:"他の自治体",value:"返礼品の対象になりうる"}], note:"住んでいる自治体にも寄付はできます。" },
  q3: { style: "flow", items: [{label:"毎月20日",value:"WAON POINT"},{label:"利用例",value:"1,000ポイント"},{label:"買い物",value:"1,500円分"}], note:"200ポイント以上から対象。2026年11月20日以降、原則1人1日5,000ポイントまで。" },
  q4: { style: "flow", items: [{label:"最初",value:"元本"},{label:"1年後",value:"元本＋利息"},{label:"次の年",value:"利息にも利息"}], note:"利益を再投資した場合の仕組みです。利率や将来の成果は保証されません。" },
  q5: { style: "flow", items: [{label:"資産形成",value:"1億円"},{label:"婚活",value:"約40人と会う"},{label:"出典",value:"2026年10月の記事"}], note:"婚活状況は記事当時の情報です。" },
  q6: { style: "compare", items: [{label:"窓際FIRE",value:"定年まで働く"},{label:"サイドFIRE",value:"運用収入＋仕事"},{label:"リーンFIRE",value:"支出を抑えて退職"}], note:"コーストFIREは老後資金の見込みを立て、生活費の分だけ働く考え方です。" },
  q7: { style: "compare", items: [{label:"年率1%",value:"約72年"},{label:"年率2%",value:"約36年"},{label:"年率12%",value:"約6年"}], note:"72÷年率（%）で求める概算です。一定の年率を前提とします。" },
  q8: { style: "ratio", ratioPct: 10.35, items: [{label:"アッパーマス層",value:"約10.35%"},{label:"それ以外の層",value:"約89.65%"}], note:"NRIの2023年推計。純金融資産は資産から負債を引いた額で、不動産を含みません。" },
  q9: { style: "flow", items: [{label:"純資産の例",value:"3,000万円"},{label:"目安",value:"0.01%"},{label:"1日あたり",value:"3,000円"}], note:"日常の支出とは別の、たまの出費を考える目安です。毎日使う意味ではありません。" },
  q10: { style: "add", items: [{label:"所得税など",value:"15.315%"},{label:"住民税",value:"5%"},{label:"通常の合計",value:"20.315%"}], note:"NISAの上場株式配当は、株式数比例配分方式の場合に国内非課税。外国税は別です。" },
};
