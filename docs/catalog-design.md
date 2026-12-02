---
name: 서울의 서재
description: 책장과 도서 검색에 적용한 표지·활자·이용 상태의 표현 규칙
colors:
  accent: "#a52f28"
  accent-hover: "#81251f"
  page: "#fbfaf7"
  paper: "#fffefa"
  ink: "#252421"
  muted: "#68645e"
  line: "#d9d4ca"
  available: "#275b46"
  attention: "#795218"
typography:
  display:
    fontFamily: "Seojae Display, Nanum Myeongjo, Noto Serif CJK KR, Batang, serif"
    fontSize: "clamp(38px, 4.8vw, 67px)"
    fontWeight: 700
    lineHeight: 1.18
    letterSpacing: "-0.04em"
  body:
    fontFamily: "Pretendard Variable, Pretendard, -apple-system, BlinkMacSystemFont, Apple SD Gothic Neo, Noto Sans KR, Malgun Gothic, sans-serif"
    fontSize: "15px"
    lineHeight: 1.6
rounded:
  control: "3px"
  jacket: "1px"
components:
  search-submit:
    textColor: "#ffffff"
    backgroundColor: "{colors.accent}"
    height: "44px"
    rounded: "{rounded.control}"
  search-field:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.control}"
  current-tab:
    textColor: "{colors.ink}"
  available-route:
    textColor: "#ffffff"
    backgroundColor: "{colors.available}"
  rating-score:
    textColor: "{colors.accent}"
---

# 서울의 서재 카탈로그

## Overview

독자는 표지와 저자로 판본을 고르고, 책장에서 읽을 수 있는 곳을 찾는다. 책장과 검색 화면은 같은 제목 활자와 입력창을 사용한다.

## Colors

붉은 잉크색은 검색·등록 버튼, 현재 탭의 밑줄과 평점 숫자에 쓴다. 짙은 녹색은 바로 이용 가능한 경로에, 황갈색은 확인이 더 필요한 안내에 쓴다. 상태 이름과 확인 시각을 글자로 함께 표시한다.

## Typography

화면 제목과 서점 이름에는 한글 명조를 쓴다. 책장 행의 제목은 고딕 18px, 모바일에서는 16px로 표시한다. 저자와 확인 시각은 더 작게 두고, 평점은 점수 옆에 원래 척도를 붙인다.

## Layout

데스크톱의 콘텐츠 폭은 최대 1216px이다. 첫 줄에는 제목 입력과 최근 담은 표지를 나란히 놓는다. 책장 목록의 왼쪽에는 이용 상태별 권수를 둔다. 760px 이하에서는 등록창, 표지, 목록 순서로 쌓고 상태 필터를 목록 위 가로 탭으로 옮긴다.

## Elevation & Depth

가는 선으로 목록 행을 나눈다. 전시된 표지는 선반에 맞춰 정렬하며, 포인터를 올리거나 키보드 포커스를 보내면 표지가 4px 올라간다.

## Components

- **표지와 책 제목**은 해당 판본의 검색 결과로 연결한다. 표지가 없으면 책 제목을 같은 자리에 표시한다.
- **검색창**에서는 입력과 실행 버튼을 한 테두리 안에 둔다. 입력에 포커스가 들어오면 바깥쪽에 붉은 윤곽선을 표시한다.
- **검색 결과**에서는 바로 이용할 곳을 먼저 제시한다. 평점은 같은 열에 정렬하고 평가 수와 원문 링크를 함께 둔다. 미확인 사이트는 펼쳐서 사유를 확인할 수 있다.
